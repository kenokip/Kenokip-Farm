// Automated reports: the daily owner report, the monthly team report (in
// role-appropriate editions) and the optional weekly owner report.
//
// One scheduled job (reportScheduler, every 15 minutes, Nairobi time) decides
// what is due from the settings in meta/reportSettings, so delivery times can
// be changed in the app without redeploying, and a run missed by a few
// minutes is caught up on the next tick.
//
// Never twice: every (report, period, recipient) has one document in
// reportDeliveries, claimed in a transaction before sending. A report that
// was accepted is not sent again unless an administrator presses Resend.
// Failures are retried up to 3 times (30 / 60 / 90 minutes later); after
// that the owner gets an in-app alert and push notification.
//
// Statuses: sending → accepted (the mail server took it for delivery) |
// failed (will retry) | failed-final | skipped (no address, inactive…).
// SMTP does not report final delivery or bounces — bounces arrive in the
// sender mailbox — so nothing here claims "delivered".
//
// Privacy: report contents never go to the logs; delivery records hold a
// masked address and the outcome only. The daily report is private to the
// owner. Monthly editions are cut down by role (reportCore.tierFor).
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const logger = require('firebase-functions/logger');
const core = require('./reportCore');
const { sendUrgentPush } = require('./push');

const RETRY_MINUTES = [30, 60, 90];
const STALE_SENDING_MS = 15 * 60 * 1000;

module.exports = function (admin, db, platform) {
  const { audit, mailer, mailCreds, MAIL_SECRETS, requireAdminLevel, requireOwner } = platform;
  const SETTINGS = db.collection('meta').doc('reportSettings');
  const STATUS = db.collection('meta').doc('reportStatus');

  async function settings() { const s = await SETTINGS.get(); return core.withDefaults(s.exists ? s.data() : {}); }
  async function appUrl() {
    try { const s = await db.collection('meta').doc('payrollSettings').get(); if (s.exists && /^https:\/\//.test(s.data().appUrl || '')) return s.data().appUrl; } catch (e) {}
    return 'https://kenokipfarm.netlify.app/';
  }
  let logoBuf = null, logoAt = 0;
  async function logo(url) {
    if (logoBuf && Date.now() - logoAt < 6 * 3600 * 1000) return logoBuf;
    try { const r = await require('node-fetch')(url, { timeout: 8000 }); if (r.ok) { logoBuf = await r.buffer(); logoAt = Date.now(); } } catch (e) {}
    return logoBuf;
  }
  async function brand(st) {
    const b = await mailer.brandInfo(), url = await appUrl();
    return Object.assign({}, b, { appUrl: url, contact: (st || await settings()).identity.senderEmail });
  }
  function generatedAt() { const d = new Date(); return core.niceDate(core.nairobiISO(d)) + ', ' + core.nairobiHM(d); }

  // ---- data ------------------------------------------------------------------
  async function load(s, e) {
    const snap = await db.collection('farms').doc('kenokip').get();
    const state = await require('./money')(admin, db).withMoney(snap.exists ? snap.data() : {});
    const x = { attendance: [], duties: [] };
    try { const a = await db.collection('attendance').where('date', '>=', s).where('date', '<=', e).get(); x.attendance = a.docs.map(function (d) { return d.data(); }); } catch (er) { logger.warn('reports: attendance not read'); }
    try { const d = await db.collection('duties').get(); x.duties = d.docs.map(function (q) { return q.data(); }); } catch (er) { logger.warn('reports: duties not read'); }
    return { state, x };
  }
  async function team() {
    const users = {}, profiles = {};
    (await db.collection('users').get()).forEach(function (d) { users[d.id] = d.data(); });
    try { (await db.collection('staffProfiles').get()).forEach(function (d) { profiles[d.id] = d.data(); }); } catch (e) {}
    return { users, profiles };
  }
  async function buildModel(kind, period, tier, st, opts) {
    opts = opts || {};
    if (opts.sample) {
      const c = core.sampleCollect(period.start, period.end);
      return kind === 'monthly' ? core.monthlyModel(c, null, tier, { period, generated: generatedAt(), sections: st.monthly.sections, sample: true })
        : Object.assign(core.dailyModel(c, { generated: generatedAt(), sections: st.daily.sections, sample: true }), kind === 'weekly' ? { kind: 'weekly', title: 'Weekly Farm Report', period } : {});
    }
    const d = opts.data || await load(kind === 'monthly' ? core.addDaysISO(period.start, -40) : period.start, period.end);
    const c = core.collect(d.state, d.x, period.start, period.end);
    if (kind === 'monthly') {
      const pp = core.previousMonthPeriod(period.start);
      const prev = core.collect(d.state, d.x, pp.start, pp.end);
      return core.monthlyModel(c, prev, tier, { period, generated: generatedAt(), sections: st.monthly.sections });
    }
    const m = core.dailyModel(c, { generated: generatedAt(), sections: st.daily.sections });
    if (kind === 'weekly') { m.kind = 'weekly'; m.title = 'Weekly Farm Report'; m.period = period; }
    return m;
  }
  async function renderEmail(m, st, withPdf) {
    const b = await brand(st);
    m.attached = !!withPdf;
    const html = core.renderHtml(m, b), text = core.renderText(m);
    const attachments = [];
    if (withPdf) {
      try {
        const pdf = await core.renderPdf(m, b, await logo(b.logoUrl));
        attachments.push({ filename: 'Kenokip-Farm-' + m.kind + '-report-' + m.period.key + (m.kind === 'monthly' ? '-' + m.tier : '') + '.pdf', content: pdf, contentType: 'application/pdf' });
      } catch (e) { logger.error('report PDF failed', { kind: m.kind, err: String(e && e.message).slice(0, 200) }); }
    }
    const subject = (m.sample ? '[TEST] ' : '') + m.title + ' – ' + m.period.label + ' – Kenokip Farm';
    return { subject, html, text, attachments: attachments.length ? attachments : undefined };
  }

  // ---- delivery --------------------------------------------------------------
  function deliveryId(kind, period, rkey) { return (kind + '_' + period.key + '_' + rkey).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 300); }
  // Claims the (report, period, recipient) slot. Returns the attempt number,
  // or null when it must not be sent (already accepted, or another copy of
  // the job is sending it right now).
  async function claim(ref, base, force) {
    return db.runTransaction(async function (t) {
      const cur = await t.get(ref), now = Date.now();
      if (cur.exists) {
        const d = cur.data();
        if (!force && (d.status === 'accepted' || d.status === 'failed-final' || d.status === 'skipped')) return null;
        if (d.status === 'sending' && now - (d.claimedAtMs || 0) < STALE_SENDING_MS) return null;
        if (!force && d.status === 'failed' && d.nextRetryAtMs && d.nextRetryAtMs > now) return null;
        const attempts = force ? 1 : (d.attempts || 0) + 1;
        t.set(ref, Object.assign({}, base, { status: 'sending', attempts, claimedAtMs: now, resent: force ? true : (d.resent || false) }), { merge: true });
        return attempts;
      }
      t.set(ref, Object.assign({}, base, { status: 'sending', attempts: 1, claimedAtMs: now, createdAtMs: now }));
      return 1;
    });
  }
  async function alertOwner(title, body) {
    try {
      const owners = await db.collection('users').where('role', '==', 'administrator').get();
      const uids = owners.docs.map(function (d) { return d.id; });
      const now = Date.now(), batch = db.batch();
      uids.forEach(function (u) { batch.set(db.collection('notifications').doc(), { uid: u, title, body, kind: 'report-failure', link: 'reports', important: true, atMs: now, read: false }); });
      await batch.commit();
      await sendUrgentPush(admin, db, uids, title, body, { urgency: 'urgent', kind: 'report-failure' });
    } catch (e) { logger.error('report failure alert failed', e); }
  }
  // Sends one report to one person, with duplicate protection and retries.
  async function deliver(kind, period, r, st, opts) {
    opts = opts || {};
    const ref = db.collection('reportDeliveries').doc(opts.test ? 'test_' + kind + '_' + Date.now() + '_' + (r.key || 'x') : deliveryId(kind, period, r.key));
    const base = { report: kind, periodKey: period.key, periodLabel: period.label, periodStart: period.start, periodEnd: period.end, recipientKey: r.key, recipientUid: r.uid || null, recipientName: r.name || '', to: mailer.maskEmail(r.email), tier: r.tier || 'full', test: !!opts.test, by: opts.by || 'schedule' };
    if (!r.email) { await ref.set(Object.assign(base, { status: 'skipped', reason: 'No registered email address', atMs: Date.now() }), { merge: true }); return 'skipped'; }
    const attempt = await claim(ref, base, !!opts.force || !!opts.test);
    if (attempt == null) return 'duplicate';
    let res;
    try {
      const m = opts.model || await buildModel(kind, period, r.tier || 'full', st, { sample: opts.test && opts.sample, data: opts.data });
      const tpl = await renderEmail(m, st, kind === 'monthly' ? st.monthly.pdf : st.daily.pdf);
      if (kind !== 'monthly') tpl.replyTo = st.identity.replyTo;
      res = await mailer.send(mailCreds(), r.email, tpl, 'report-' + kind + (opts.test ? '-test' : ''), { headers: { 'X-Kenokip-Report': kind + ' ' + period.key } });
    } catch (e) {
      res = { status: 'failed', error: 'Report could not be prepared: ' + String(e && e.message).slice(0, 160) };
      logger.error('report build failed', { kind, period: period.key, err: String(e && e.message).slice(0, 200) });
    }
    const now = Date.now();
    if (res.status === 'sent') {
      await ref.set({ status: 'accepted', acceptedAtMs: now, atMs: now, response: res.response || '', error: null, nextRetryAtMs: null }, { merge: true });
      return 'accepted';
    }
    const final = opts.test || res.status === 'skipped' || attempt >= RETRY_MINUTES.length;
    await ref.set({ status: final ? (res.status === 'skipped' ? 'skipped' : 'failed-final') : 'failed', atMs: now, error: String(res.error || 'Unknown error').slice(0, 300), nextRetryAtMs: final ? null : now + RETRY_MINUTES[attempt - 1] * 60000 }, { merge: true });
    if (final && !opts.test) await alertOwner('⚠️ Report not delivered', 'The ' + kind + ' report for ' + period.label + ' could not be sent to ' + mailer.maskEmail(r.email) + ' after ' + attempt + ' attempt(s): ' + String(res.error || '').slice(0, 120));
    return final ? 'failed-final' : 'failed';
  }

  function ownerRecipient(st, which) { return { key: 'owner', email: core.cleanEmail(which === 'weekly' ? st.weekly.recipient : st.daily.recipient), name: 'Farm owner', tier: 'full' }; }
  async function runOwnerReport(kind, period, st, opts) {
    opts = opts || {};
    const r = await deliver(kind, period, ownerRecipient(st, kind), st, opts);
    return { sent: r === 'accepted' ? 1 : 0, results: [r] };
  }
  async function runMonthly(period, st, opts) {
    opts = opts || {};
    const t = await team();
    const { recipients, skipped } = core.monthlyRecipients(st, t.users, t.profiles);
    const list = opts.onlyUid ? recipients.filter(function (r) { return r.uid === opts.onlyUid; }) : recipients;
    const data = await load(core.addDaysISO(period.start, -40), period.end);
    const models = {};
    const results = [];
    for (const r of list) {
      if (!models[r.tier]) models[r.tier] = await buildModel('monthly', period, r.tier, st, { data });
      results.push(await deliver('monthly', period, { key: r.uid, uid: r.uid, email: r.email, name: r.name, tier: r.tier }, st, Object.assign({}, opts, { model: models[r.tier] })));
    }
    return { sent: results.filter(function (x) { return x === 'accepted'; }).length, results, skipped };
  }
  async function markRun(id, out) { await db.collection('reportRuns').doc(id).set(Object.assign({ atMs: Date.now() }, out), { merge: true }); }

  // ---- the scheduler -----------------------------------------------------------
  async function tick(now) {
    now = now || new Date();
    const st = await settings();
    const today = core.nairobiISO(now), minNow = core.hmToMin(core.nairobiHM(now)), dom = Number(today.slice(8, 10)), dow = core.nairobiDow(now);
    const done = [];
    const runOnce = async function (id, fn) {
      const r = await db.collection('reportRuns').doc(id).get();
      if (r.exists && r.data().complete) return;
      const out = await fn();
      const failed = (out.results || []).filter(function (x) { return x === 'failed' || x === 'failed-final'; }).length;
      await markRun(id, { complete: !failed, sent: out.sent, failed, total: (out.results || []).length });
      done.push(id + ': ' + out.sent + '/' + (out.results || []).length);
    };
    if (st.daily.enabled && minNow >= core.hmToMin(st.daily.time)) {
      await runOnce('daily_' + today, function () { return runOwnerReport('daily', core.dayPeriod(today), st); });
    }
    if (st.monthly.enabled && dom >= st.monthly.day && dom <= st.monthly.day + 2 && (dom > st.monthly.day || minNow >= core.hmToMin(st.monthly.time))) {
      const p = core.previousMonthPeriod(today);
      await runOnce('monthly_' + p.key, function () { return runMonthly(p, st); });
    }
    if (st.weekly.enabled && ((dow === 1 && minNow >= core.hmToMin(st.weekly.time)) || dow === 2)) {
      const p = core.previousWeekPeriod(today);
      await runOnce('weekly_' + p.key, function () { return runOwnerReport('weekly', p, st); });
    }
    // Retries that are due.
    // (single-field query: no composite index needed)
    const due = await db.collection('reportDeliveries').where('status', '==', 'failed').limit(50).get();
    for (const d of due.docs.filter(function (q) { return (q.data().nextRetryAtMs || 0) <= Date.now(); }).slice(0, 20)) {
      const v = d.data(), period = v.report === 'monthly' ? core.monthPeriod(Number(v.periodKey.slice(0, 4)), Number(v.periodKey.slice(5, 7))) : v.report === 'weekly' ? Object.assign(core.previousWeekPeriod(core.addDaysISO(v.periodStart, 8)), {}) : core.dayPeriod(v.periodKey);
      let r;
      if (v.recipientKey === 'owner') r = ownerRecipient(st, v.report);
      else {
        const t = await team(), u = t.users[v.recipientUid], why = core.exclusionReason(u, t.profiles[v.recipientUid]);
        if (why) { await d.ref.set({ status: 'skipped', reason: why, nextRetryAtMs: null }, { merge: true }); continue; }
        r = { key: v.recipientKey, uid: v.recipientUid, email: core.cleanEmail(u.email), name: u.name || '', tier: core.tierFor(u, v.tier) };
      }
      const res = await deliver(v.report, period, r, st);
      done.push('retry ' + d.id + ': ' + res);
    }
    return done;
  }

  const reportScheduler = onSchedule({ schedule: 'every 15 minutes', timeZone: core.TZ, region: 'us-central1', secrets: MAIL_SECRETS, timeoutSeconds: 540, memory: '512MiB' }, async () => {
    const started = Date.now();
    try {
      const done = await tick(new Date());
      await STATUS.set({ lastRunAtMs: started, lastOkAtMs: Date.now(), lastRunMs: Date.now() - started, lastDone: done.slice(-10), lastError: null }, { merge: true });
      if (done.length) logger.info('reports', { done });
    } catch (e) {
      logger.error('reportScheduler failed', { err: String(e && e.message).slice(0, 300) });
      await STATUS.set({ lastRunAtMs: started, lastError: String(e && e.message).slice(0, 300), lastErrorAtMs: Date.now() }, { merge: true }).catch(function () {});
      const s = await STATUS.get().catch(function () { return null; });
      const lastAlert = s && s.exists ? s.data().lastAlertAtMs || 0 : 0;
      if (Date.now() - lastAlert > 6 * 3600 * 1000) { await STATUS.set({ lastAlertAtMs: Date.now() }, { merge: true }).catch(function () {}); await alertOwner('⚠️ Automated reports stopped', 'The report scheduler hit an error: ' + String(e && e.message).slice(0, 120)); }
    }
  });

  // ---- callables (Settings → Automated reports & email) ------------------------
  function periodFrom(kind, d) {
    const today = core.nairobiISO(new Date());
    if (kind === 'monthly') {
      const m = /^(\d{4})-(\d{2})$/.exec(String(d.period || ''));
      if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) { const p = core.monthPeriod(Number(m[1]), Number(m[2])); if (p.end > today) throw new HttpsError('invalid-argument', 'That month has not finished yet.'); return p; }
      return core.previousMonthPeriod(today);
    }
    if (kind === 'weekly') return core.previousWeekPeriod(today);
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(String(d.period || '')) ? d.period : today;
    if (iso > today) throw new HttpsError('invalid-argument', 'That day has not happened yet.');
    return core.dayPeriod(iso);
  }
  function kindOf(d) { const k = d && d.kind; if (k !== 'daily' && k !== 'monthly' && k !== 'weekly') throw new HttpsError('invalid-argument', 'Unknown report.'); return k; }
  // The owner's private reports (daily, weekly) are for the owner only;
  // monthly editions are for the owner and co-administrator.
  function authFor(kind, request) { return kind === 'monthly' ? requireAdminLevel(request) : requireOwner(request); }

  const saveReportSettings = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const owner = auth.token.role === 'administrator';
    const d = request.data || {};
    const cur = (await SETTINGS.get()).data() || {};
    const next = Object.assign({}, cur);
    if (d.identity || d.daily || d.weekly || d.weeklyTeamDigest !== undefined) {
      if (!owner) throw new HttpsError('permission-denied', 'Only the farm owner can change the sender identity and the private owner reports.');
      if (d.identity) {
        const id = d.identity;
        if (!core.cleanEmail(id.senderEmail) || !core.cleanEmail(id.replyTo)) throw new HttpsError('invalid-argument', 'Enter valid sender and reply-to addresses.');
        next.identity = { senderName: String(id.senderName || '').slice(0, 60), senderEmail: core.cleanEmail(id.senderEmail), replyTo: core.cleanEmail(id.replyTo), smtpHost: String(id.smtpHost || '').trim().toLowerCase().slice(0, 120), smtpPort: Number(id.smtpPort) || 465 };
      }
      if (d.daily) {
        if (!core.cleanEmail(d.daily.recipient)) throw new HttpsError('invalid-argument', 'Enter a valid email address for the daily report.');
        next.daily = { enabled: d.daily.enabled !== false, time: d.daily.time, recipient: core.cleanEmail(d.daily.recipient), pdf: d.daily.pdf !== false, sections: d.daily.sections || {} };
      }
      if (d.weekly) next.weekly = { enabled: d.weekly.enabled === true, time: d.weekly.time, recipient: core.cleanEmail(d.weekly.recipient) || null };
      if (d.weeklyTeamDigest !== undefined) next.weeklyTeamDigest = d.weeklyTeamDigest === true;
    }
    if (d.monthly) {
      const ids = new Set((await db.collection('users').get()).docs.map(function (x) { return x.id; }));
      next.monthly = { enabled: d.monthly.enabled !== false, day: d.monthly.day, time: d.monthly.time, pdf: d.monthly.pdf !== false, sections: d.monthly.sections || {},
        recipients: Array.isArray(d.monthly.recipients) ? d.monthly.recipients.filter(function (r) { return r && ids.has(String(r.uid)); }).map(function (r) { return { uid: String(r.uid), tier: core.TIERS.indexOf(r.tier) !== -1 ? r.tier : 'auto' }; }).slice(0, 200) : null };
    }
    const clean = core.withDefaults(next);
    await SETTINGS.set({ identity: clean.identity, daily: clean.daily, monthly: clean.monthly, weekly: clean.weekly, weeklyTeamDigest: clean.weeklyTeamDigest, updatedAtMs: Date.now(), updatedBy: auth.uid });
    mailer.resetIdentityCache();
    await audit(auth, 'report-settings', 'Daily ' + (clean.daily.enabled ? 'on ' + clean.daily.time : 'off') + ' · monthly ' + (clean.monthly.enabled ? 'on' : 'off') + ' · weekly ' + (clean.weekly.enabled ? 'on' : 'off') + ' · sender ' + clean.identity.senderEmail);
    return { ok: true };
  });

  // Who would get the monthly report and why others would not.
  const getReportRecipients = onCall({ region: 'us-central1' }, async (request) => {
    requireAdminLevel(request);
    const st = await settings(), t = await team();
    const r = core.monthlyRecipients(st, t.users, t.profiles);
    const all = Object.keys(t.users).map(function (uid) {
      const u = t.users[uid], why = core.exclusionReason(u, t.profiles[uid]);
      return { uid, name: u.name || '', email: u.email ? mailer.maskEmail(u.email) : '', role: u.role || '', jobTitle: u.jobTitle || '', maxTier: core.maxTierFor(u), eligible: !why, reason: why };
    });
    return { recipients: r.recipients.map(function (x) { return { uid: x.uid, tier: x.tier }; }), skipped: r.skipped, team: all, configured: !!st.monthly.recipients };
  });

  const previewReport = onCall({ region: 'us-central1', timeoutSeconds: 120, memory: '512MiB' }, async (request) => {
    const d = request.data || {}, kind = kindOf(d); authFor(kind, request);
    const st = await settings(), period = periodFrom(kind, d);
    const tier = kind === 'monthly' ? (core.TIERS.indexOf(d.tier) !== -1 ? d.tier : 'full') : 'full';
    const m = await buildModel(kind, period, tier, st, {});
    m.attached = kind === 'monthly' ? st.monthly.pdf : st.daily.pdf;
    const out = { html: core.renderHtml(m, await brand(st)), period: period.label };
    if (d.pdf === true) out.pdfBase64 = (await core.renderPdf(m, await brand(st), await logo((await brand(st)).logoUrl))).toString('base64');
    return out;
  });

  // A delivery test with SAMPLE figures, to the caller's own address (or, for
  // the owner report, to the configured owner recipient). No real records.
  const sendTestReport = onCall({ region: 'us-central1', secrets: MAIL_SECRETS, timeoutSeconds: 120, memory: '512MiB' }, async (request) => {
    const d = request.data || {}, kind = kindOf(d), auth = authFor(kind, request);
    const st = await settings(), period = periodFrom(kind, {});
    const me = (await db.collection('users').doc(auth.uid).get()).data() || {};
    const email = kind === 'monthly' ? core.cleanEmail(me.email || auth.token.email) : (d.to === 'me' ? core.cleanEmail(me.email || auth.token.email) : core.cleanEmail(st.daily.recipient));
    if (!email) throw new HttpsError('failed-precondition', 'There is no email address to send the test to.');
    const tier = kind === 'monthly' ? (core.TIERS.indexOf(d.tier) !== -1 ? d.tier : 'full') : 'full';
    const r = await deliver(kind, period, { key: auth.uid, uid: auth.uid, email, name: me.name || '', tier }, st, { test: true, sample: true, by: auth.uid });
    await audit(auth, 'report-test', kind + ' test → ' + mailer.maskEmail(email) + ' · ' + r);
    return { status: r, to: mailer.maskEmail(email) };
  });

  // Generate a real report now (resend = send again even if it went before).
  const runReportNow = onCall({ region: 'us-central1', secrets: MAIL_SECRETS, timeoutSeconds: 540, memory: '512MiB' }, async (request) => {
    const d = request.data || {}, kind = kindOf(d), auth = authFor(kind, request);
    const st = await settings(), period = periodFrom(kind, d);
    const opts = { force: d.resend === true, by: auth.uid, onlyUid: typeof d.uid === 'string' ? d.uid : null };
    const out = kind === 'monthly' ? await runMonthly(period, st, opts) : await runOwnerReport(kind, period, st, opts);
    await audit(auth, 'report-run', kind + ' ' + period.key + (opts.force ? ' (resend)' : '') + ' · ' + out.sent + '/' + out.results.length + ' accepted');
    return { period: period.label, sent: out.sent, results: out.results, skipped: (out.skipped || []).length };
  });

  // Mail account and sender-domain checks (SPF, DKIM, DMARC, MX).
  async function domainCheck(domain) {
    const dns = require('dns').promises;
    const txt = async function (name) { try { return (await dns.resolveTxt(name)).map(function (r) { return r.join(''); }); } catch (e) { return null; } };
    const out = { domain };
    try { out.mx = (await dns.resolveMx(domain)).sort(function (a, b) { return a.priority - b.priority; }).map(function (r) { return r.exchange; }); } catch (e) { out.mx = []; }
    const root = await txt(domain) || [];
    out.spf = root.filter(function (r) { return /^v=spf1/i.test(r); })[0] || null;
    out.dmarc = ((await txt('_dmarc.' + domain)) || []).filter(function (r) { return /^v=DMARC1/i.test(r); })[0] || null;
    out.dkim = [];
    for (const sel of ['google', 'default', 'selector1', 'selector2', 'zoho', 'zmail', 'k1', 's1', 's2', 'mail', 'dkim', 'x', 'smtp', 'mxvault']) {
      const r = await txt(sel + '._domainkey.' + domain);
      if (r && r.some(function (v) { return /v=DKIM1|p=/i.test(v); })) out.dkim.push(sel);
    }
    const mx = out.mx.join(' ').toLowerCase();
    out.mailHost = /google|googlemail/.test(mx) ? 'Google Workspace' : /outlook|protection\.outlook/.test(mx) ? 'Microsoft 365' : /zoho/.test(mx) ? 'Zoho Mail' : out.mx.length ? out.mx[0] : 'No MX record';
    return out;
  }
  const checkEmailSetup = onCall({ region: 'us-central1', secrets: MAIL_SECRETS, timeoutSeconds: 60 }, async (request) => {
    const auth = requireAdminLevel(request);
    const st = await settings();
    const account = await mailer.verifyAccount(mailCreds());
    const dom = await domainCheck(st.identity.senderEmail.split('@')[1]);
    // Plain-language advice from what was found.
    const advice = [], spf = String(dom.spf || '').toLowerCase(), host = String(st.identity.smtpHost || '');
    const zoho = /zoho/i.test(dom.mailHost), google = /google/i.test(dom.mailHost);
    if (zoho && !/zoho/i.test(host)) advice.push('This domain\'s mail is hosted by Zoho. Set "Mail server" to smtp.zoho.com (smtppro.zoho.com for a paid Zoho Workplace account; .eu / .in for those regions), port 465, and store the Zoho login and an app password in the GMAIL_USER / GMAIL_APP_PASSWORD secrets. Sending through Gmail would fail SPF for ' + dom.domain + '.');
    if (google && host) advice.push('This domain\'s mail is hosted by Google. Leave "Mail server" empty to send through Google.');
    if (dom.spf && /zoho/i.test(host) && spf.indexOf('zoho') === -1) advice.push('SPF does not include Zoho — add include:zoho.com.');
    if (!dom.spf) advice.push('No SPF record — receiving servers cannot confirm the farm is allowed to send this mail.');
    if (!dom.dkim.length) advice.push('No DKIM key found at the usual names — turn on DKIM signing in your mail host.');
    if (!dom.dmarc) advice.push('No DMARC record — add one (start with p=none).');
    else if (/p=none/i.test(dom.dmarc)) advice.push('DMARC is in monitoring mode (p=none). Once reports show only Zoho sending, consider p=quarantine.');
    if (account.configured && !account.senderMatchesAccount) advice.push('The mailbox login is not ' + st.identity.senderEmail + '. Use that mailbox\'s own login, or make sure it may send as that address, or the From address may be rewritten.');
    const result = { checkedAtMs: Date.now(), account, domain: dom, advice };
    await STATUS.set({ emailCheck: result }, { merge: true });
    await audit(auth, 'email-check', 'Login ' + (account.ok ? 'OK' : 'failed') + ' · SPF ' + (dom.spf ? 'yes' : 'no') + ' · DKIM ' + (dom.dkim.length ? dom.dkim.join(',') : 'none found') + ' · DMARC ' + (dom.dmarc ? 'yes' : 'no'));
    return result;
  });

  return { triggers: { reportScheduler, saveReportSettings, getReportRecipients, previewReport, sendTestReport, runReportNow, checkEmailSetup }, _test: { tick, deliver, runMonthly, runOwnerReport, claim, deliveryId, domainCheck } };
};
