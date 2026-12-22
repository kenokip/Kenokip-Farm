// Automated reports (functions/reportCore.js + reports.js + mailer.js):
// the 14 staging scenarios, run against an in-memory Firestore and a fake
// mail server — no real email is sent and no real records are used.
const path = require('path');
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const FN = path.join(__dirname, '..', '..', 'functions');
const Module = require('module');

// ---- a fake mail server (nodemailer) -------------------------------------------
const sent = []; let mailMode = 'ok';
const realLoad = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'nodemailer') return { createTransport: function (opts) { return {
    verify: async function () { if (mailMode === 'down') throw new Error('Invalid login: 535 Authentication failed'); return true; },
    sendMail: async function (m) {
      if (mailMode === 'down') throw new Error('Connection refused');
      sent.push(Object.assign({ transport: opts }, m));
      if (mailMode === 'reject') return { accepted: [], rejected: [m.to], response: '550 No such user' };
      return { accepted: [m.to], rejected: [], response: '250 2.0.0 OK queued', messageId: '<id' + sent.length + '@test>' };
    } }; } };
  if (req === './push' || /[\\/]push$/.test(req)) return { sendUrgentPush: async function () { pushes.push(arguments[3]); } };
  if (req === 'node-fetch') return async function () { return { ok: false }; };
  return realLoad.apply(this, arguments);
};
const pushes = [];

// ---- an in-memory Firestore ------------------------------------------------------
function makeDb(seed) {
  const store = new Map(Object.entries(seed || {}).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const snap = (p) => ({ id: p.split('/').pop(), ref: docRef(p), exists: store.has(p), data: () => store.has(p) ? JSON.parse(JSON.stringify(store.get(p))) : undefined });
  function docRef(p) { return {
    id: p.split('/').pop(), path: p,
    get: async () => snap(p),
    set: async (v, o) => { store.set(p, o && o.merge && store.has(p) ? Object.assign(store.get(p), JSON.parse(JSON.stringify(v))) : JSON.parse(JSON.stringify(v))); },
    update: async (v) => { store.set(p, Object.assign(store.get(p) || {}, v)); },
    create: async (v) => { if (store.has(p)) { const e = new Error('ALREADY_EXISTS'); e.code = 6; throw e; } store.set(p, v); },
    delete: async () => { store.delete(p); },
  }; }
  function query(col, filters, lim) {
    return {
      where: (f, op, v) => query(col, filters.concat([[f, op, v]]), lim),
      orderBy: () => query(col, filters, lim), limit: (n) => query(col, filters, n),
      get: async () => {
        let docs = [...store.keys()].filter(k => k.startsWith(col + '/') && k.split('/').length === 2).map(snap)
          .filter(s => filters.every(([f, op, v]) => { const x = s.data()[f]; return op === '==' ? x === v : op === '>=' ? x >= v : op === '<=' ? x <= v : op === '<' ? x < v : true; }));
        if (lim) docs = docs.slice(0, lim);
        return { docs, size: docs.length, empty: !docs.length, forEach: (f) => docs.forEach(f) };
      },
    };
  }
  const db = {
    store,
    collection: (c) => Object.assign(query(c, []), { doc: (id) => docRef(c + '/' + (id || ('auto' + Math.random().toString(36).slice(2)))), add: async (v) => { const r = docRef(c + '/auto' + Math.random().toString(36).slice(2)); await r.set(v); return r; } }),
    runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, v, o) => { r.set(v, o); }, update: (r, v) => { r.update(v); } }),
    batch: () => { const ops = []; return { set: (r, v) => ops.push(() => r.set(v)), delete: (r) => ops.push(() => r.delete()), commit: async () => { for (const o of ops) await o(); } }; },
  };
  return db;
}
const get = (db, p) => db.store.get(p);
const list = (db, col) => [...db.store.entries()].filter(([k]) => k.startsWith(col + '/')).map(([k, v]) => Object.assign({ _id: k.split('/')[1] }, v));

// ---- test farm (made-up records) ----------------------------------------------------
const D = '2026-12-22';
function farm() {
  return {
    settings: { traySize: 30 },
    flock: [{ id: 'b1', count: 200, dateAdded: '2026-01-01', removals: [{ date: D, count: 3, reason: 'died' }, { date: '2026-12-21', count: 5, reason: 'sold' }] }],
    eggs: [{ id: 'e1', date: D, total: 150 }, { id: 'e0', date: '2026-12-21', total: 999 }, { id: 'n1', date: '2026-11-03', total: 100 }, { id: 'n2', date: '2026-11-30', total: 120 }],
    incomes: [
      { id: 'i1', date: D, category: 'Egg Sales', amount: 6000 },
      { id: 'i1', date: D, category: 'Egg Sales', amount: 6000 },                                   // the same record twice
      { id: 'i2', date: D, category: 'Milk Sales', amount: 2000, paymentStatus: 'owed', payments: [{ date: D, amount: 500 }], customerName: 'Test Dairy Buyer', dueDate: '2026-12-30' },
      { id: 'i3', date: '2026-12-21', category: 'Egg Sales', amount: 70000 },                         // yesterday: must not appear
      { id: 'm1', date: '2026-11-10', category: 'Egg Sales', amount: 9000 },
    ],
    expenses: [{ id: 'x1', date: D, category: 'Feed', amount: 3000 }, { id: 'x2', date: D, category: 'Transport', amount: 800, paymentStatus: 'owed', payments: [] }, { id: 'm2', date: '2026-11-12', category: 'Labour', amount: 4000 }],
    feedLogs: [{ id: 'f1', date: D, quantityKg: 20 }],
    feedStock: { onHandKg: 30, lowStockKg: 50, restocks: [{ date: '2026-12-01', quantityKg: 200 }] },
    healthRecords: [{ id: 'h1', date: D, type: 'illness', title: 'Coughing in batch 1' }],
    livestock: { cattle: { journal: [], calvings: [], services: [] } },
    customers: [{ id: 'c1', name: 'New Shop', createdDate: D }],
  };
}
const USERS = {
  'users/owner': { role: 'administrator', name: 'Test Owner', email: 'owner.test@example.com' },
  'users/co': { role: 'coadmin', name: 'Co Admin', email: 'co.test@example.com' },
  'users/sup': { role: 'employee', jobTitle: 'supervisor', name: 'Sup Test', email: 'sup.test@example.com' },
  'users/hand': { role: 'employee', jobTitle: 'farmhand', name: 'Hand Test', email: 'hand.test@example.com' },
  'users/noemail': { role: 'employee', jobTitle: 'farmhand', name: 'No Email' },
  'users/gone': { role: 'employee', jobTitle: 'farmhand', name: 'Gone Test', email: 'gone.test@example.com' },
  'users/off': { role: 'employee', jobTitle: 'vet', name: 'Disabled Test', email: 'off.test@example.com', disabled: true },
  'staffProfiles/gone': { employmentStatus: 'left' },
};
function setup(extra) {
  const db = makeDb(Object.assign({ 'farms/kenokip': farm() }, USERS, extra || {}));
  for (const k of Object.keys(require.cache)) if (/functions[\\/](reports|mailer|reportCore|platform|money)\.js$/.test(k)) delete require.cache[k];
  const mailer = require(path.join(FN, 'mailer'))({}, db);
  const audits = [];
  const err = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
  const requireAuth = (r) => { if (!r.auth) throw err('unauthenticated', 'Sign in'); const role = r.auth.token.role; if (['administrator', 'coadmin', 'employee'].indexOf(role) === -1) throw err('permission-denied', 'not team'); return r.auth; };
  const platform = {
    audit: async (a, act, d) => audits.push(act + ' ' + d), mailer, mailCreds: () => ({ user: 'info@kenokipfarm.co.ke', pass: 'test-only-password' }), MAIL_SECRETS: [],
    requireAdminLevel: (r) => { const a = requireAuth(r); if (a.token.role !== 'administrator' && a.token.role !== 'coadmin') throw err('permission-denied', 'admin only'); return a; },
    requireOwner: (r) => { const a = requireAuth(r); if (a.token.role !== 'administrator') throw err('permission-denied', 'owner only'); return a; },
  };
  const mod = require(path.join(FN, 'reports'))({}, db, platform);
  return { db, mod, audits };
}
const as = (uid, role, data) => ({ auth: { uid, token: { role } }, data: data || {} });
const call = async (fn, req) => { try { return { ok: true, v: await fn.run(req) }; } catch (e) { return { ok: false, code: e.code, msg: e.message }; } };
const at = (iso, hm) => new Date(iso + 'T' + hm + ':00+03:00');
const core = require(path.join(FN, 'reportCore'));

(async () => {
  // 9. Reporting periods.
  const p = core.previousMonthPeriod('2026-02-01');
  ok(p.start === '2026-01-01' && p.end === '2026-01-31' && p.label === 'January 2026', '9. a report sent on 1 February covers 1–31 January');
  ok(core.previousMonthPeriod('2027-01-01').start === '2026-12-01' && core.previousMonthPeriod('2027-01-01').end === '2026-12-31', '9. on 1 January it covers December of the year before');
  ok(core.previousMonthPeriod('2028-03-01').end === '2028-02-29' && core.previousMonthPeriod('2027-03-01').end === '2027-02-28', '9. February has 29 days in a leap year (2028) and 28 otherwise');
  ok(core.previousMonthPeriod('2026-05-01').end === '2026-04-30', '9. 30-day months end on the 30th');
  const w = core.previousWeekPeriod('2026-12-21');
  ok(w.start === '2026-12-14' && w.end === '2026-12-20', '9. the weekly report covers the Monday–Sunday just ended');

  // 10. Nairobi time.
  ok(core.nairobiISO(new Date('2026-12-22T21:30:00Z')) === '2026-12-23' && core.nairobiHM(new Date('2026-12-22T16:00:00Z')) === '19:00', '10. dates and times are East Africa Time (21:30 UTC is already the 23rd in Nairobi; 16:00 UTC is 7 pm)');

  // Figures: period, duplicates, paid/unpaid, Not recorded.
  const c = core.collect(farm(), {}, D, D);
  ok(c.income === 8000 && c.salesTotal === 8000, 'a record stored twice is counted once, and yesterday\'s KSh 70,000 sale is not in today\'s report');
  ok(c.incomePaid === 6500 && c.incomeOwed === 1500, 'paid and unpaid sales are kept apart (KSh 6,500 received, 1,500 still owed)');
  ok(c.expense === 3800 && c.expensePaid === 3000 && c.expenseOwed === 800 && c.net === 4200, 'expenses split paid / unpaid; net operating result = income − expenses');
  ok(c.cashIn === 6500 && c.receivableTotal === 1500 && c.payableTotal === 800, 'cash in counts money actually received; balances owed both ways');
  ok(c.eggs === 150 && c.birds === 192 && c.died === 3, 'eggs, birds on the farm and deaths come from the records');
  ok(c.milk === null && c.feedKg === 20, 'milk with no record is "not recorded" (null), not zero');
  const dm = core.dailyModel(c, { generated: 'test' });
  const rowsOf = (m, key) => (m.sections.find(s => s.key === key) || { rows: [] }).rows;
  ok(rowsOf(dm, 'livestock').some(r => r[0] === 'Milk produced' && r[1] === 'Not recorded'), 'the daily report says "Not recorded" for milk');
  ok(dm.alerts.some(a => a[0] === 'urgent' && /health incident/.test(a[1])) && dm.alerts.some(a => /Low stock: Feed/.test(a[1])), 'alerts: the health incident is urgent, low feed is flagged');
  ok(/net operating result/i.test(dm.summary.join(' ')) && /not been paid/.test(dm.summary.join(' ')), 'the management summary names the net result and the unpaid sales');
  const noSales = core.collect(Object.assign(farm(), { incomes: [] }), {}, D, D);
  ok(noSales.salesTotal === 0 && rowsOf(core.dailyModel(noSales, {}), 'sales')[0][1] === 'KSh 0 · 0 sale(s)', 'with no sales entered, recorded sales show as KSh 0 with "0 sales"');

  // 4. Role editions.
  const mp = core.monthPeriod(2026, 11), mc = core.collect(farm(), {}, mp.start, mp.end);
  const html = (t) => core.renderHtml(core.monthlyModel(mc, null, t, { period: mp, generated: 'x' }), {});
  ok(/Net operating result/.test(html('full')) && /Expenses by category/.test(html('full')), '4. the full edition has finance, expenses and net result');
  ok(!/Net operating result|Expenses by category|Total expenses|owes/.test(html('manager')) && /Sales recorded/.test(html('manager')), '4. the managers edition has sales but no expenses, net result or balances');
  ok(!/KSh/.test(html('general')), '4. the team edition has no money figures at all');
  ok(!/salary|salaries/i.test(core.renderText(core.monthlyModel(mc, null, 'full', { period: mp }))) || /Salaries are not itemised/.test(html('full')), '4. no edition lists salaries');
  ok(core.tierFor({ role: 'employee', jobTitle: 'farmhand' }, 'full') === 'general' && core.tierFor({ role: 'coadmin' }, 'general') === 'general', '4. a configured edition can lower what someone gets but never raise it');

  // 1, 2. Daily owner report from the farm address.
  let t = setup();
  sent.length = 0;
  let done = await t.mod._test.tick(at(D, '18:59'));
  ok(sent.length === 0, '10. at 6:59 pm Nairobi time the daily report has not gone yet');
  done = await t.mod._test.tick(at(D, '19:00'));
  ok(sent.length === 1 && sent[0].to === 'enock@kenokipfarm.co.ke', '2. at 7:00 pm the daily report goes to enock@kenokipfarm.co.ke only');
  ok(sent[0].from === '"Kenokip Farm" <info@kenokipfarm.co.ke>' && sent[0].replyTo === 'enock@kenokipfarm.co.ke', '1. it comes from "Kenokip Farm" <info@kenokipfarm.co.ke> with replies to enock@kenokipfarm.co.ke');
  ok(sent[0].envelope && sent[0].envelope.from === 'info@kenokipfarm.co.ke', '1. the envelope sender is the signed-in mailbox');
  ok(/Daily Farm Report/.test(sent[0].subject) && /Tuesday, 22 December 2026/.test(sent[0].subject), '2. subject names the report and the day');
  ok(sent[0].attachments && sent[0].attachments[0].content.slice(0, 4).toString() === '%PDF', '11. the daily report has a PDF attached');
  const dd = get(t.db, 'reportDeliveries/daily_2026-12-22_owner');
  ok(dd && dd.status === 'accepted' && /^en\*\*\*@/.test(dd.to) && !('html' in dd), '9. the delivery is recorded as "accepted" with a masked address and no report contents');

  // 8. Duplicate runs.
  await t.mod._test.tick(at(D, '19:15'));
  await t.mod._test.tick(at(D, '19:30'));
  ok(sent.length === 1, '8. later scheduler ticks the same evening do not send it again');
  await t.mod._test.deliver('daily', core.dayPeriod(D), { key: 'owner', email: 'enock@kenokipfarm.co.ke' }, core.withDefaults({}));
  ok(sent.length === 1, '8. a second copy of the job (same report, same day) is refused by the delivery record');

  // 3, 5, 6. Monthly team distribution.
  sent.length = 0;
  await t.mod._test.tick(at('2026-12-01', '07:59'));
  ok(!sent.some(m => /Monthly/.test(m.subject)), '3. the monthly report waits until 8:00 am on the 1st');
  await t.mod._test.tick(at('2026-12-01', '08:00'));
  const monthly = sent.filter(m => /Monthly/.test(m.subject));
  const tos = monthly.map(m => m.to).sort();
  ok(tos.join(',') === 'co.test@example.com,hand.test@example.com,owner.test@example.com,sup.test@example.com', '3. the monthly report goes to the four active team members with an email address');
  ok(monthly.every(m => /November 2026/.test(m.subject)), '9. sent on 1 December, it covers November 2026');
  ok(!tos.includes('gone.test@example.com') && !tos.includes('off.test@example.com'), '6. a person who left and a disabled account get nothing');
  const skipped = list(t.db, 'reportDeliveries').filter(d => d.report === 'monthly' && d.status === 'skipped');
  ok(!list(t.db, 'reportDeliveries').some(d => d.recipientUid === 'noemail' && d.status === 'accepted'), '5. the employee with no registered email gets nothing');
  const rec = await call(t.mod.triggers.getReportRecipients, as('owner', 'administrator'));
  const why = (uid) => (rec.v.team.find(x => x.uid === uid) || {}).reason;
  ok(why('noemail') === 'No registered email address' && /Not active/.test(why('gone')) && why('off') === 'Account disabled', '5/6. Settings shows why each person is left out');
  const handMail = monthly.find(m => m.to === 'hand.test@example.com'), ownerMail = monthly.find(m => m.to === 'owner.test@example.com'), supMail = monthly.find(m => m.to === 'sup.test@example.com');
  ok(!/KSh/.test(handMail.html) && /Team edition/.test(handMail.html), '4. the farmhand receives the team edition (no money)');
  ok(/Managers edition/.test(supMail.html) && !/Net operating result/.test(supMail.html), '4. the supervisor receives the managers edition');
  ok(/Owner &amp; administrators edition/.test(ownerMail.html) && /Net operating result/.test(ownerMail.html), '4. the owner receives the full edition');
  ok(monthly.every(m => m.attachments && m.attachments[0].filename.endsWith('.pdf')), '11. every monthly email carries its own PDF edition');
  ok(Buffer.byteLength(ownerMail.html) < 90000, '6. the email itself stays small (' + Math.round(Buffer.byteLength(ownerMail.html) / 1024) + ' KB, under Gmail\'s clipping size)');
  const n0 = sent.length;
  await t.mod._test.tick(at('2026-12-02', '09:00'));
  ok(!sent.slice(n0).some(m => /Monthly/.test(m.subject)), '8. the next day the monthly report is not sent again');

  // 7. Failed delivery, retries, owner alert.
  t = setup(); sent.length = 0; pushes.length = 0; mailMode = 'reject';
  await t.mod._test.tick(at(D, '19:05'));
  let fd = get(t.db, 'reportDeliveries/daily_2026-12-22_owner');
  ok(fd.status === 'failed' && fd.attempts === 1 && fd.nextRetryAtMs > Date.now() && /refused/.test(fd.error), '7. a refused email is recorded as failed (not "sent"), with the reason and a retry time');
  for (let i = 0; i < 2; i++) { t.db.store.get('reportDeliveries/daily_2026-12-22_owner').nextRetryAtMs = Date.now() - 1; await t.mod._test.tick(at(D, '20:00')); }
  fd = get(t.db, 'reportDeliveries/daily_2026-12-22_owner');
  ok(fd.status === 'failed-final' && fd.attempts === 3, '7. after three attempts it stops retrying');
  ok(list(t.db, 'notifications').some(n => n.kind === 'report-failure' && n.uid === 'owner') && pushes.length > 0, '7. the owner gets an in-app alert and a push notification');
  mailMode = 'down'; sent.length = 0;
  const v = await call(t.mod.triggers.checkEmailSetup, as('owner', 'administrator'));
  ok(v.ok && v.v.account.ok === false && /535/.test(v.v.account.error), '1. the email check reports a failed mailbox login with the server\'s answer');
  mailMode = 'ok';

  // 12. Manual generation and resend.
  t = setup(); sent.length = 0;
  let r = await call(t.mod.triggers.runReportNow, as('owner', 'administrator', { kind: 'daily', period: D }));
  ok(r.ok && r.v.sent === 1 && sent.length === 1, '12. the owner can generate today\'s report on demand');
  r = await call(t.mod.triggers.runReportNow, as('owner', 'administrator', { kind: 'daily', period: D }));
  ok(r.ok && r.v.sent === 0 && sent.length === 1, '12. pressing it again does not send a duplicate');
  r = await call(t.mod.triggers.runReportNow, as('owner', 'administrator', { kind: 'daily', period: D, resend: true }));
  ok(r.ok && r.v.sent === 1 && sent.length === 2 && get(t.db, 'reportDeliveries/daily_2026-12-22_owner').resent === true, '12. "Resend" sends it again and marks the record as resent');
  r = await call(t.mod.triggers.runReportNow, as('owner', 'administrator', { kind: 'monthly', period: '2026-11', uid: 'sup', resend: true }));
  ok(r.ok && r.v.sent === 1 && sent[sent.length - 1].to === 'sup.test@example.com', '12. one person\'s monthly report can be resent');
  r = await call(t.mod.triggers.runReportNow, as('owner', 'administrator', { kind: 'monthly', period: '2030-01' }));
  ok(!r.ok && /not finished/.test(r.msg), '12. a month that has not finished cannot be reported');

  // 13. Test emails carry sample figures only.
  sent.length = 0;
  r = await call(t.mod.triggers.sendTestReport, as('owner', 'administrator', { kind: 'daily' }));
  ok(r.ok && r.v.status === 'accepted' && sent[0].to === 'enock@kenokipfarm.co.ke' && /^\[TEST\]/.test(sent[0].subject), '13. "Send a test" sends a [TEST] daily report to the owner address');
  ok(/SAMPLE DATA/.test(sent[0].html) && !/Coughing in batch 1|Test Dairy Buyer|6,500/.test(sent[0].html), '13. the test uses sample figures — no real farm records in it');
  r = await call(t.mod.triggers.sendTestReport, as('co', 'coadmin', { kind: 'monthly', tier: 'general' }));
  ok(r.ok && sent[1].to === 'co.test@example.com' && /SAMPLE DATA/.test(sent[1].html), '13. a monthly test goes to the person who asked, with sample figures');

  // 14. Unauthorised access.
  const deny = async (fn, req, what) => { const x = await call(fn, req); ok(!x.ok && /permission-denied|unauthenticated/.test(x.code), '14. ' + what); };
  await deny(t.mod.triggers.previewReport, as('hand', 'employee', { kind: 'monthly' }), 'an employee cannot preview any report');
  await deny(t.mod.triggers.previewReport, as('co', 'coadmin', { kind: 'daily' }), 'the co-administrator cannot open the owner\'s private daily report');
  await deny(t.mod.triggers.runReportNow, as('sup', 'employee', { kind: 'monthly', uid: 'owner' }), 'an employee cannot generate someone else\'s (or the owner\'s) report');
  await deny(t.mod.triggers.saveReportSettings, as('co', 'coadmin', { identity: { senderEmail: 'x@evil.example', replyTo: 'x@evil.example' } }), 'the co-administrator cannot change the sender identity');
  await deny(t.mod.triggers.saveReportSettings, as('hand', 'employee', { monthly: { enabled: false } }), 'an employee cannot change report settings');
  await deny(t.mod.triggers.runReportNow, { data: { kind: 'monthly' } }, 'a signed-out caller is refused');
  await deny(t.mod.triggers.getReportRecipients, as('x', 'customer', {}), 'an account outside the team is refused');
  r = await call(t.mod.triggers.saveReportSettings, as('co', 'coadmin', { monthly: { enabled: true, recipients: [{ uid: 'hand', tier: 'full' }, { uid: 'stranger', tier: 'full' }] } }));
  const ms = get(t.db, 'meta/reportSettings').monthly.recipients;
  ok(r.ok && ms.length === 1 && ms[0].uid === 'hand', '14. the co-administrator can manage monthly recipients; unknown accounts are dropped');
  const prev = await call(t.mod.triggers.previewReport, as('owner', 'administrator', { kind: 'monthly', period: '2026-11', tier: 'general', pdf: true }));
  ok(prev.ok && /Team edition/.test(prev.v.html) && Buffer.from(prev.v.pdfBase64, 'base64').slice(0, 4).toString() === '%PDF', '11. preview returns the email and the PDF for the chosen edition');

  // Settings and the change-over.
  {
    const fresh = setup(); sent.length = 0;
    const m = require(path.join(FN, 'mailer'))({}, fresh.db);
    await m.send({ user: 'old.farm@gmail.com', pass: 'x' }, 'someone@example.com', { subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' }, 'test');
    ok(/<old\.farm@gmail\.com>$/.test(sent[0].from) && sent[0].replyTo === 'old.farm@gmail.com', 'until the new settings are saved, existing emails go out exactly as before (from the signed-in mailbox)');
    fresh.db.store.set('meta/reportSettings', { updatedAtMs: 1, identity: { senderName: 'Kenokip Farm', senderEmail: 'info@kenokipfarm.co.ke', replyTo: 'enock@kenokipfarm.co.ke', smtpHost: 'smtp.zoho.com', smtpPort: 465 } });
    m.resetIdentityCache();
    await m.send({ user: 'info@kenokipfarm.co.ke', pass: 'x' }, 'someone@example.com', { subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' }, 'test');
    ok(sent[1].from === '"Kenokip Farm" <info@kenokipfarm.co.ke>' && sent[1].transport.host === 'smtp.zoho.com' && sent[1].transport.secure === true && sent[1].replyTo === 'enock@kenokipfarm.co.ke', 'once saved, every email uses the farm identity through the configured mail server (Zoho, port 465, TLS)');
  }
  r = await call(t.mod.triggers.saveReportSettings, as('owner', 'administrator', { identity: { senderName: 'Kenokip Farm', senderEmail: 'INFO@kenokipfarm.co.ke', replyTo: 'enock@kenokipfarm.co.ke' }, daily: { enabled: true, time: '18:30', recipient: 'enock@kenokipfarm.co.ke' }, weekly: { enabled: false } }));
  const ss = get(t.db, 'meta/reportSettings');
  ok(r.ok && ss.identity.senderEmail === 'info@kenokipfarm.co.ke' && ss.daily.time === '18:30' && ss.weekly.enabled === false, 'the owner saves identity and schedules (addresses normalised)');
  r = await call(t.mod.triggers.saveReportSettings, as('owner', 'administrator', { daily: { recipient: 'not-an-email' } }));
  ok(!r.ok && r.code === 'invalid-argument', 'an invalid daily recipient is refused');
  const d0 = core.withDefaults({});
  ok(d0.daily.recipient === 'enock@kenokipfarm.co.ke' && d0.identity.senderEmail === 'info@kenokipfarm.co.ke' && d0.identity.senderName === 'Kenokip Farm' && d0.daily.time === '19:00' && d0.monthly.time === '08:00' && d0.monthly.day === 1 && d0.weekly.enabled === false, 'defaults: daily 7 pm to enock@, monthly 8 am on the 1st, weekly off, sender info@ as "Kenokip Farm"');
  const fs = require('fs');
  const notices = fs.readFileSync(path.join(FN, 'notices.js'), 'utf8'), digest = fs.readFileSync(path.join(FN, 'digest.js'), 'utf8');
  ok((notices.match(/replacedByReports\(\)\)/g) || []).length === 2, 'the old daily and weekly summary emails stand down once the new settings are saved');
  ok(/weeklyTeamDigest !== true/.test(digest) && !/fmtKES\(income\) \+/.test(digest), 'the old whole-team weekly digest is off by default and no longer carries money figures');
  ok(!/GMAIL_APP_PASSWORD|password/i.test(fs.readFileSync(path.join(__dirname, '..', '..', 'app.js'), 'utf8').match(/reportSettings[\s\S]{0,4000}/)[0].replace(/password-reset|Password/g, '')), 'no mail password or secret appears in the app code');
})().catch(e => { console.log('FAIL crashed: ' + (e && e.stack)); process.exitCode = 1; });
