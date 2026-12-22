// Notifications centre (stage 3): announcements from the owner / co-admin,
// the daily / weekly farm summary email, and a nightly clean-up of old
// in-app notifications.
//
// In-app notifications are documents in `notifications` ({uid, title,
// body, kind, link, atMs, read}); each person can read only their own and
// may only flip `read` (firestore.rules). Every writer is a Cloud Function.
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const logger = require('firebase-functions/logger');
const { sendUrgentPush } = require('./push');
const { claimOnce, scheduleKey, pruneClaims } = require('./once');

const MONEY_ROLES = { administrator: 1, coadmin: 1 };
function str(v, max) { return String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max || 120); }
function text(v, max) { return String(v == null ? '' : v).replace(/\u0000/g, '').replace(/\r\n/g, '\n').trim().slice(0, max || 2000); }
function nairobiISO(d) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(d || new Date()); }
function addDaysISO(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function inRange(iso, s, e) { return !!iso && iso >= s && iso <= e; }
function kes(n) { return 'KSh ' + Math.round(n || 0).toLocaleString('en-KE'); }
function num(n) { return Math.round(n || 0).toLocaleString('en-KE'); }
function niceDate(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); }

// Farm summary for a date range, from the farm record (same shapes the app
// writes) plus a few collections. Pure function of its inputs so it can be
// unit-tested.
function buildSummary(state, s, e, extra) {
  state = state || {}; extra = extra || {};
  const tray = (state.settings && state.settings.traySize) || 30;
  const eggs = (state.eggs || []).filter(function (x) { return inRange(x.date, s, e); }).reduce(function (a, x) { return a + (Number(x.total) || 0); }, 0);
  const eggDays = new Set((state.eggs || []).filter(function (x) { return inRange(x.date, s, e); }).map(function (x) { return x.date; })).size;
  const eggLoss = (state.eggLosses || []).filter(function (x) { return inRange(x.date, s, e); }).reduce(function (a, x) { return a + (Number(x.count) || 0); }, 0);
  const feed = (state.feedLogs || []).filter(function (x) { return inRange(x.date, s, e); });
  const feedKg = feed.reduce(function (a, x) { return a + (Number(x.quantityKg) || 0); }, 0);
  const feedCost = feed.reduce(function (a, x) { return a + (Number(x.cost) || 0); }, 0);
  const inc = (state.incomes || []).filter(function (x) { return inRange(x.date, s, e); });
  const exp = (state.expenses || []).filter(function (x) { return inRange(x.date, s, e); });
  const income = inc.reduce(function (a, x) { return a + (Number(x.amount) || 0); }, 0);
  const expenses = exp.reduce(function (a, x) { return a + (Number(x.amount) || 0); }, 0);
  const byCat = function (list) { const m = {}; list.forEach(function (x) { const k = x.category || 'Other'; m[k] = (m[k] || 0) + (Number(x.amount) || 0); }); return Object.keys(m).map(function (k) { return [k, m[k]]; }).sort(function (a, b) { return b[1] - a[1]; }); };
  let added = 0, died = 0, sold = 0, other = 0, birds = 0;
  (state.flock || []).forEach(function (b) {
    if (!b.resex && inRange(b.dateAdded, s, e)) added += Number(b.count) || 0;
    let c = b.dateAdded <= e ? (Number(b.count) || 0) : 0;
    (b.removals || []).forEach(function (r) {
      if (r.date <= e) c -= Number(r.count) || 0;
      if (r.reason === 'resexed' || !inRange(r.date, s, e)) return;
      if (r.reason === 'died' || r.reason === 'predator') died += Number(r.count) || 0;
      else if (r.reason === 'sold') sold += Number(r.count) || 0;
      else other += Number(r.count) || 0;
    });
    birds += Math.max(0, c);
  });
  const cattle = (state.livestock && state.livestock.cattle) || {};
  const milk = (cattle.journal || []).filter(function (x) { return inRange(x.date, s, e); }).reduce(function (a, x) { return a + (Number(x.quantity) || 0); }, 0);
  const health = (state.healthRecords || []).filter(function (x) { return inRange(x.date, s, e); }).length;
  return {
    eggs, trays: Math.floor(eggs / tray), eggDays, eggLoss, feedKg, feedCost, income, expenses, net: income - expenses,
    incomeByCat: byCat(inc).slice(0, 4), expenseByCat: byCat(exp).slice(0, 4), added, died, sold, other, birds, milk, health,
    applications: extra.applications || 0, messages: extra.messages || 0, salariesDue: extra.salariesDue || 0, salariesDueAmount: extra.salariesDueAmount || 0,
  };
}
function summarySections(sum, kind, withMoney) {
  const sec = [];
  const prod = [['🥚 Eggs collected', num(sum.eggs) + ' (' + num(sum.trays) + ' trays)' + (kind === 'weekly' && sum.eggDays ? ' · logged on ' + sum.eggDays + ' of 7 days' : '')]];
  if (sum.eggLoss) prod.push(['Eggs lost / broken', num(sum.eggLoss)]);
  if (sum.milk) prod.push(['🥛 Milk', (Math.round(sum.milk * 10) / 10).toLocaleString('en-KE') + ' litres']);
  prod.push(['🌾 Feed used', (Math.round(sum.feedKg * 10) / 10).toLocaleString('en-KE') + ' kg' + (withMoney && sum.feedCost ? ' · ' + kes(sum.feedCost) : '')]);
  sec.push({ title: 'Production', rows: prod });
  const flock = [['🐔 Birds on the farm', num(sum.birds)]];
  if (sum.added) flock.push(['Added', num(sum.added)]);
  if (sum.died) flock.push(['Died / taken by predators', num(sum.died)]);
  if (sum.sold) flock.push(['Sold', num(sum.sold)]);
  if (sum.health) flock.push(['Health records', num(sum.health)]);
  sec.push({ title: 'Flock & health', rows: flock });
  if (withMoney) {
    const money = [['💰 Income', kes(sum.income)], ['Expenses', kes(sum.expenses)], [sum.net >= 0 ? 'Profit' : 'Loss', (sum.net < 0 ? '− ' : '') + kes(Math.abs(sum.net))]];
    sum.incomeByCat.forEach(function (c) { money.push(['· ' + c[0], kes(c[1])]); });
    if (sum.expenseByCat.length) money.push(['Biggest cost', sum.expenseByCat[0][0] + ' · ' + kes(sum.expenseByCat[0][1])]);
    sec.push({ title: 'Money', rows: money });
  }
  const todo = [];
  if (sum.applications) todo.push(['📨 New job applications', num(sum.applications)]);
  if (sum.messages) todo.push(['✉️ Unanswered messages', num(sum.messages)]);
  if (withMoney && sum.salariesDue) todo.push(['💼 Salaries due in 7 days', num(sum.salariesDue) + ' · ' + kes(sum.salariesDueAmount)]);
  if (kind === 'daily' && !sum.eggs) todo.push(['⚠️ Reminder', 'No eggs were recorded today']);
  if (todo.length) sec.push({ title: 'Needs your attention', rows: todo });
  return sec;
}

module.exports = function (admin, db, platform) {
  const { audit, mailer, mailCreds, MAIL_SECRETS, requireAdminLevel, requireOwner } = platform;
  const appUrl = async function () {
    try { const s = await db.collection('meta').doc('payrollSettings').get(); if (s.exists && s.data().appUrl) return s.data().appUrl; } catch (e) {}
    return 'https://kenokipfarm.netlify.app/';
  };

  // ---- Announcements --------------------------------------------------------
  const sendAnnouncement = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const auth = requireAdminLevel(request);
    const d = request.data || {};
    const title = str(d.title, 90), body = text(d.body, 1500);
    if (title.length < 2) throw new HttpsError('invalid-argument', 'Give the announcement a title.');
    if (body.length < 2) throw new HttpsError('invalid-argument', 'Write the announcement.');
    const team = await db.collection('users').get();
    const known = {}; team.forEach(function (u) { known[u.id] = u.data(); });
    let uids = d.target === 'some'
      ? Array.from(new Set((Array.isArray(d.uids) ? d.uids : []).map(String))).filter(function (u) { return known[u] && u !== auth.uid; })
      : Object.keys(known).filter(function (u) { return u !== auth.uid && !known[u].disabled; });
    uids = uids.slice(0, 300);
    if (!uids.length) throw new HttpsError('invalid-argument', d.target === 'some' ? 'Choose at least one team member.' : 'There is nobody else on the team yet.');
    const by = (known[auth.uid] && (known[auth.uid].name || known[auth.uid].email)) || auth.token.email || 'Admin';
    const important = d.important === true;
    const now = Date.now();
    const ann = await db.collection('announcements').add({ title, body, important, byUid: auth.uid, byName: by, atMs: now, everyone: d.target !== 'some', uids, count: uids.length });
    for (let i = 0; i < uids.length; i += 400) {
      const batch = db.batch();
      uids.slice(i, i + 400).forEach(function (u) {
        batch.set(db.collection('notifications').doc(), { uid: u, title: '📣 ' + title, body, kind: 'announcement', link: '', important, from: by, annId: ann.id, atMs: now, read: false });
      });
      await batch.commit();
    }
    try { await sendUrgentPush(admin, db, uids, '📣 ' + title, body, { urgency: important ? 'urgent' : 'normal', kind: 'announcement' }); } catch (e) { logger.error('announcement push failed', e); }
    let emailed = 0;
    if (d.email === true) {
      const url = await appUrl();
      for (const u of uids) {
        const to = known[u].email;
        if (!to) continue;
        const r = await mailer.send(mailCreds(), to, mailer.templates.notification({ subject: (important ? '📣 Important: ' : '📣 ') + title + ' – Kenokip Farm', title, body: body + '\n\n— ' + by, buttonText: 'Open the app', url }), 'announcement');
        if (r.status === 'sent') emailed++;
      }
    }
    await ann.update({ emailed });
    await audit(auth, 'announcement-sent', title + ' → ' + (d.target === 'some' ? uids.length + ' people' : 'whole team') + (emailed ? ' · ' + emailed + ' emailed' : ''));
    return { ok: true, people: uids.length, emailed };
  });

  // ---- Farm summary email ------------------------------------------------------
  // The old daily / weekly summary emails stand down once the owner has saved
  // Automated reports settings (reports.js); until then they keep working so
  // nothing goes quiet during the change-over.
  async function replacedByReports() {
    try { const r = await db.collection('meta').doc('reportSettings').get(); return r.exists && !!r.data().updatedAtMs; } catch (e) { return false; }
  }
  async function summarySettings() {
    const s = await db.collection('meta').doc('summarySettings').get();
    const d = s.exists ? s.data() : {};
    let recipients = Array.isArray(d.recipients) ? d.recipients : null;
    if (!recipients) {
      const owners = await db.collection('users').where('role', '==', 'administrator').get();
      recipients = owners.docs.map(function (x) { return x.id; });
    }
    return { daily: d.daily === true, weekly: d.weekly !== false, recipients };
  }
  async function extras(s, e, todayIso) {
    const startMs = new Date(s + 'T00:00:00+03:00').getTime(), endMs = new Date(e + 'T23:59:59+03:00').getTime();
    const out = {};
    try { const a = await db.collection('applications').where('status', '==', 'new').get(); out.applications = a.docs.filter(function (x) { const t = x.data().submittedAtMs || 0; return t >= startMs && t <= endMs; }).length; } catch (er) {}
    try { const m = await db.collection('contactMessages').where('status', '==', 'new').get(); out.messages = m.size; } catch (er) {}
    try {
      const p = await db.collection('payslips').where('dueDate', '>=', todayIso).get();
      const soon = p.docs.map(function (x) { return x.data(); }).filter(function (x) { return x.status !== 'paid' && x.dueDate <= addDaysISO(todayIso, 7); });
      out.salariesDue = soon.length; out.salariesDueAmount = soon.reduce(function (a, x) { return a + Math.max(0, (x.net || 0) - (x.paidAmount || 0)); }, 0);
    } catch (er) {}
    return out;
  }
  async function sendSummary(kind, onlyUids) {
    const today = nairobiISO(new Date());
    const s = kind === 'weekly' ? addDaysISO(today, -7) : today;
    const e = kind === 'weekly' ? addDaysISO(today, -1) : today;
    const snap = await db.collection('farms').doc('kenokip').get();
    const farmData = await require('./money')(admin, db).withMoney(snap.exists ? snap.data() : {});
    const sum = buildSummary(farmData, s, e, await extras(s, e, today));
    const st = await summarySettings();
    const uids = onlyUids || st.recipients;
    const url = await appUrl();
    const label = kind === 'weekly' ? niceDate(s) + ' – ' + niceDate(e) : niceDate(e);
    const results = [];
    for (const u of uids) {
      const us = await db.collection('users').doc(u).get();
      if (!us.exists || !us.data().email || us.data().disabled) continue;
      const ud = us.data();
      const withMoney = !!MONEY_ROLES[ud.role] || ud.jobTitle === 'financial';
      const tpl = mailer.templates.farmSummary({ kind, label, name: String(ud.name || '').split(' ')[0], sections: summarySections(sum, kind, withMoney), url });
      results.push((await mailer.send(mailCreds(), ud.email, tpl, kind + '-summary')).status);
    }
    return { sent: results.filter(function (x) { return x === 'sent'; }).length, total: results.length, summary: sum };
  }
  const saveSummarySettings = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireOwner(request);
    const d = request.data || {};
    const team = await db.collection('users').get();
    const ids = new Set(team.docs.map(function (x) { return x.id; }));
    const recipients = (Array.isArray(d.recipients) ? d.recipients : []).map(String).filter(function (u) { return ids.has(u); }).slice(0, 50);
    await db.collection('meta').doc('summarySettings').set({ daily: d.daily === true, weekly: d.weekly === true, recipients, updatedAtMs: Date.now(), updatedBy: auth.uid });
    await audit(auth, 'summary-settings', 'Daily ' + (d.daily ? 'on' : 'off') + ' · weekly ' + (d.weekly ? 'on' : 'off') + ' · ' + recipients.length + ' recipient(s)');
    return { ok: true };
  });
  const sendSummaryNow = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const auth = requireAdminLevel(request);
    const kind = request.data && request.data.kind === 'weekly' ? 'weekly' : 'daily';
    const r = await sendSummary(kind, [auth.uid]);
    if (!r.total) throw new HttpsError('failed-precondition', 'Your account has no email address.');
    if (!r.sent) throw new HttpsError('unavailable', 'The email could not be sent — check Team → Email delivery.');
    return { ok: true };
  });
  const dailySummary = onSchedule({ schedule: '30 19 * * *', timeZone: 'Africa/Nairobi', region: 'us-central1', secrets: MAIL_SECRETS }, async (event) => {
    if (!(await claimOnce(db, scheduleKey('dailySummary', event)))) return;
    if (await replacedByReports()) { logger.info('dailySummary: replaced by reportScheduler'); return; }
    try { const st = await summarySettings(); if (st.daily) { const r = await sendSummary('daily'); logger.info('daily summary', r.sent, '/', r.total); } } catch (e) { logger.error('dailySummary failed', e); }
  });
  const weeklySummary = onSchedule({ schedule: '20 7 * * 1', timeZone: 'Africa/Nairobi', region: 'us-central1', secrets: MAIL_SECRETS }, async (event) => {
    if (!(await claimOnce(db, scheduleKey('weeklySummary', event)))) return;
    if (await replacedByReports()) { logger.info('weeklySummary: replaced by reportScheduler'); return; }
    try { const st = await summarySettings(); if (st.weekly) { const r = await sendSummary('weekly'); logger.info('weekly summary', r.sent, '/', r.total); } } catch (e) { logger.error('weeklySummary failed', e); }
  });

  // ---- Clean-up: notifications older than 90 days ---------------------------------
  const pruneNotifications = onSchedule({ schedule: '15 3 * * *', timeZone: 'Africa/Nairobi', region: 'us-central1' }, async () => {
    try {
      const cutoff = Date.now() - 90 * 24 * 3600 * 1000;
      for (let round = 0; round < 10; round++) {
        const old = await db.collection('notifications').where('atMs', '<', cutoff).limit(400).get();
        if (old.empty) break;
        const batch = db.batch(); old.docs.forEach(function (d) { batch.delete(d.ref); }); await batch.commit();
      }
    } catch (e) { logger.error('pruneNotifications failed', e); }
    // "Already handled" markers (once.js) older than a week.
    try { await pruneClaims(db); } catch (e) { logger.error('pruning eventClaims failed', e); }
  });

  return { triggers: { sendAnnouncement, saveSummarySettings, sendSummaryNow, dailySummary, weeklySummary, pruneNotifications }, buildSummary, summarySections };
};
