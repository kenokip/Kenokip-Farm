// Stage 1 of the platform upgrade: password reset that actually reports
// what happened, team invites, configurable permissions (Technician role,
// sensor access), the audit log, and the public farm snapshot that keeps
// money and customer details away from signed-out visitors.
'use strict';

const crypto = require('crypto');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const { sendUrgentPush } = require('./push');

const GMAIL_USER = defineSecret('GMAIL_USER');
const GMAIL_APP_PASSWORD = defineSecret('GMAIL_APP_PASSWORD');
const MAIL_SECRETS = [GMAIL_USER, GMAIL_APP_PASSWORD];

const JOB_TITLES = ['supervisor', 'vet', 'financial', 'farmhand', 'technician'];
const DEFAULT_PERMS = {
  sensorManage: ['technician'],                                  // add / remove boxes, change limits & lights
  sensorView: ['supervisor', 'farmhand', 'vet', 'technician'],  // see readings & alerts
};
const ROLE_LABELS = { administrator: 'Administrator (owner)', coadmin: 'Co-Administrator', supervisor: 'Supervisor', vet: 'Vet / Doctor', financial: 'Financial Staff', farmhand: 'Farmhand', technician: 'Technician' };

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function credsOf() {
  let user = '', pass = '';
  try { user = GMAIL_USER.value(); } catch (e) {}
  try { pass = GMAIL_APP_PASSWORD.value(); } catch (e) {}
  return { user, pass };
}

module.exports = function (admin, db) {
  const mailer = require('./mailer')(admin, db);

  // Signed in AND part of the farm team. A login that exists in Firebase
  // Auth but was never given a team role (e.g. a self-registered account)
  // is refused here, not just later.
  function requireAuth(request) {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
    const role = request.auth.token && request.auth.token.role;
    if (role !== 'administrator' && role !== 'coadmin' && role !== 'employee') {
      throw new HttpsError('permission-denied', 'This account is not part of the farm team. Ask the administrator to add you.');
    }
    return request.auth;
  }
  function requireAdminLevel(request) {
    const a = requireAuth(request);
    if (a.token.role !== 'administrator' && a.token.role !== 'coadmin') throw new HttpsError('permission-denied', 'Only the administrator or co-administrator can do this.');
    return a;
  }
  function requireOwner(request) {
    const a = requireAuth(request);
    if (a.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the farm owner (administrator) can do this.');
    return a;
  }

  // Audit log: server-written entries for sensitive actions. Never stores
  // passwords, tokens, links or document contents — just who, what, when.
  async function audit(auth, action, detail, extra) {
    try {
      await db.collection('auditLog').add(Object.assign({
        atMs: Date.now(), uid: auth ? auth.uid : null, email: auth && auth.token ? (auth.token.email || null) : null,
        role: auth && auth.token ? (auth.token.role || null) : null, jobTitle: auth && auth.token ? (auth.token.jobTitle || null) : null,
        action: String(action).slice(0, 60), detail: String(detail || '').slice(0, 300), source: 'server',
      }, extra || {}));
    } catch (e) { logger.error('audit write failed', e); }
  }

  async function getPerms() {
    const snap = await db.collection('meta').doc('permissions').get();
    const d = snap.exists ? snap.data() : {};
    return {
      sensorManage: Array.isArray(d.sensorManage) ? d.sensorManage : DEFAULT_PERMS.sensorManage,
      sensorView: Array.isArray(d.sensorView) ? d.sensorView : DEFAULT_PERMS.sensorView,
    };
  }
  async function canManageSensors(auth) {
    if (!auth) return false;
    if (auth.token.role === 'administrator' || auth.token.role === 'coadmin') return true;
    if (auth.token.role !== 'employee') return false;
    const perms = await getPerms();
    return perms.sensorManage.indexOf(auth.token.jobTitle) !== -1;
  }

  // Simple fixed-window limiter in Firestore (rateLimits is closed to clients).
  async function allow(key, max, windowMs) {
    const ref = db.collection('rateLimits').doc(sha(key));
    return db.runTransaction(async function (tx) {
      const s = await tx.get(ref);
      const now = Date.now();
      let d = s.exists ? s.data() : { start: now, count: 0 };
      if (now - d.start > windowMs) d = { start: now, count: 0 };
      if (d.count >= max) return false;
      tx.set(ref, { start: d.start, count: d.count + 1, expireAtMs: d.start + windowMs });
      return true;
    });
  }

  // Addresses the app itself runs on. A reset link that opens the app
  // directly is only ever built for one of these — never for an address
  // the request merely claims, or a stranger could ask for a reset with
  // their own site as the "app" and catch the one-time code.
  const APP_HOSTS = ['kenokipfarm.netlify.app', 'kenokip-farm.netlify.app', 'kenokip-farm.web.app', 'kenokip-farm.firebaseapp.com', 'localhost', '127.0.0.1'];
  function appBase(continueUrl) {
    try {
      const u = new URL(continueUrl);
      if (APP_HOSTS.indexOf(u.hostname) === -1) return null;
      if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
      return u.origin + u.pathname;
    } catch (e) { return null; }
  }
  // Firebase makes the secure one-time code. When the request came from the
  // app, the email link opens the app itself (it shows its own "choose a
  // new password" screen and then the sign-in form), instead of Firebase's
  // plain page that leaves people stranded.
  async function resetLink(email, continueUrl) {
    let link = null;
    if (continueUrl && /^https:/.test(continueUrl)) {
      try { link = await admin.auth().generatePasswordResetLink(email, { url: continueUrl }); }
      catch (e) { logger.warn('reset link without continue URL', { code: e.code, continueUrl }); }
    }
    if (!link) link = await admin.auth().generatePasswordResetLink(email);
    const base = continueUrl ? appBase(continueUrl) : null;
    if (base) {
      try {
        const code = new URL(link).searchParams.get('oobCode');
        if (code) return base + '?mode=resetPassword&oobCode=' + encodeURIComponent(code);
      } catch (e) {}
    }
    return link;
  }
  function cleanContinueUrl(u) {
    const s = String(u || '');
    return /^https?:\/\/[a-z0-9.-]+(:\d+)?(\/[^\s]*)?$/i.test(s) ? s.slice(0, 200) : null;
  }

  // Forgot-password: the app calls this instead of Firebase's built-in
  // email. Firebase still makes the secure, single-use, time-limited link;
  // we just deliver it in the farm's own branded email and log the result.
  // The answer never says whether the email has an account. mode:'fallback'
  // tells the app to also try Firebase's built-in email (mail not set up or
  // the send failed).
  const requestPasswordReset = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const email = String((request.data && request.data.email) || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) throw new HttpsError('invalid-argument', 'Enter a valid email address.');
    const ip = (request.rawRequest && (request.rawRequest.ip || request.rawRequest.headers['x-forwarded-for'])) || 'unknown';
    if (!(await allow('pwreset-email:' + email, 3, 15 * 60 * 1000)) || !(await allow('pwreset-ip:' + ip, 10, 60 * 60 * 1000))) {
      throw new HttpsError('resource-exhausted', 'Too many reset requests. Wait 15 minutes and try again.');
    }
    let user;
    try { user = await admin.auth().getUserByEmail(email); }
    catch (e) {
      await mailer.log({ type: 'password-reset', to: mailer.maskEmail(email), status: 'skipped', error: 'No account with this email.' });
      return { ok: true };
    }
    if (user.disabled) {
      await mailer.log({ type: 'password-reset', to: mailer.maskEmail(email), status: 'skipped', error: 'Account is disabled.' });
      return { ok: true };
    }
    let link;
    try { link = await resetLink(email, cleanContinueUrl(request.data && request.data.continueUrl)); }
    catch (e) {
      await mailer.log({ type: 'password-reset', to: mailer.maskEmail(email), status: 'failed', error: 'Could not create link: ' + (e.code || e.message) });
      return { ok: true, mode: 'fallback' };
    }
    let name = null;
    try { const u = await db.collection('users').doc(user.uid).get(); name = u.exists ? (u.data().name || null) : null; } catch (e) {}
    const r = await mailer.send(credsOf(), email, mailer.templates.passwordReset({ email, link, name }), 'password-reset');
    await audit({ uid: user.uid, token: { email } }, 'password-reset-requested', 'Reset email ' + r.status);
    await require('./accountsec').accountEvent('password-reset', { uid: user.uid, email }, 'Password reset email requested (' + r.status + ').', { request });
    return r.status === 'sent' ? { ok: true } : { ok: true, mode: 'fallback' };
  });

  // Administrator sends a test email (to themselves by default) and sees the
  // real result — the way to prove Gmail is set up before relying on it.
  const sendTestEmail = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const auth = requireAdminLevel(request);
    const to = String((request.data && request.data.to) || auth.token.email || '').trim();
    if (!to) throw new HttpsError('invalid-argument', 'No address to send to.');
    const when = new Date().toLocaleString('en-GB', { timeZone: 'Africa/Nairobi' });
    const r = await mailer.send(credsOf(), to, mailer.templates.test({ when }), 'test');
    return { status: r.status, error: r.error || null, from: credsOf().user ? mailer.maskEmail(credsOf().user) : null };
  });

  // Welcome / "set your password" email for a team member, or a reset link
  // the administrator sends for someone who is locked out.
  const sendTeamInvite = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const auth = requireAdminLevel(request);
    const uid = String((request.data && request.data.uid) || '');
    const kind = (request.data && request.data.kind) === 'reset' ? 'reset' : 'welcome';
    if (!uid) throw new HttpsError('invalid-argument', 'Which team member?');
    let user;
    try { user = await admin.auth().getUser(uid); } catch (e) { throw new HttpsError('not-found', 'That account no longer exists.'); }
    if (!user.email) throw new HttpsError('failed-precondition', 'That account has no email address.');
    const prof = await db.collection('users').doc(uid).get();
    const pd = prof.exists ? prof.data() : {};
    const link = await resetLink(user.email, cleanContinueUrl(request.data && request.data.continueUrl));
    const tpl = kind === 'welcome'
      ? mailer.templates.welcome({ email: user.email, link, name: pd.name, roleLabel: ROLE_LABELS[pd.role === 'employee' ? pd.jobTitle : pd.role] })
      : mailer.templates.passwordReset({ email: user.email, link, name: pd.name });
    const r = await mailer.send(credsOf(), user.email, tpl, kind === 'welcome' ? 'team-welcome' : 'password-reset-by-admin');
    await audit(auth, kind === 'welcome' ? 'team-invite-sent' : 'reset-link-sent', (pd.name || mailer.maskEmail(user.email)) + ' — ' + r.status);
    return { status: r.status, error: r.error || null };
  });

  // Permissions the owner can change from the app. Stage 1 covers sensors;
  // later stages add payroll, recruitment and inbox access here.
  const setPermissions = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireOwner(request);
    await require('./accountsec').requireStepUp(request, 'change team permissions');
    const d = request.data || {};
    const clean = function (arr) { return Array.from(new Set((Array.isArray(arr) ? arr : []).filter(function (j) { return JOB_TITLES.indexOf(j) !== -1; }))); };
    const next = { sensorManage: clean(d.sensorManage), sensorView: clean(d.sensorView) };
    next.sensorManage.forEach(function (j) { if (next.sensorView.indexOf(j) === -1) next.sensorView.push(j); });
    // Payroll: only Co-Administrator and/or Financial Staff can ever be
    // allowed, and team members' view of their own payslips is on/off.
    if (d.payrollManage !== undefined) next.payrollManage = (Array.isArray(d.payrollManage) ? d.payrollManage : []).filter(function (x) { return x === 'coadmin' || x === 'financial'; });
    if (d.payslipSelfView !== undefined) next.payslipSelfView = d.payslipSelfView === true;
    const before = await getPerms();
    await db.collection('meta').doc('permissions').set(Object.assign({}, next, { updatedAtMs: Date.now(), updatedBy: auth.uid }), { merge: true });
    const lbl = function (a) { return a.length ? a.map(function (j) { return ROLE_LABELS[j] || j; }).join(', ') : 'nobody'; };
    await audit(auth, 'permissions-changed',
      'Manage sensors: ' + lbl(before.sensorManage) + ' → ' + lbl(next.sensorManage) + ' · View sensors: ' + lbl(before.sensorView) + ' → ' + lbl(next.sensorView) +
      (next.payrollManage ? ' · Payroll: ' + lbl(next.payrollManage) : '') + (next.payslipSelfView !== undefined ? ' · Own payslips visible: ' + (next.payslipSelfView ? 'yes' : 'no') : ''));
    return { ok: true, permissions: next };
  });

  // ---- Public farm snapshot ------------------------------------------------
  // farms/kenokip (the full record) is now readable only by signed-in team
  // members. Guests read farmsPublic/kenokip instead: the same record with
  // money, buyers, customers and prices removed. Rebuilt on every save.
  const DROP_TOP = ['expenses', 'incomes', 'customers', 'trash', 'feedPlan'];
  const ZERO_KEYS = new Set(['cost', 'amount', 'saleAmount', 'acquisitionCost', 'price', 'unitPrice', 'pricePerUnit', 'totalCost', 'salePrice', 'fee']);
  const DROP_KEYS = new Set(['buyer', 'buyerPhone', 'customerId', 'customerName', 'phone', 'email', 'linkedExpenseId', 'linkedAcqExpenseId', 'linkedIncomeId', 'receiptUrl', 'mpesaRef', 'ownerPhone', 'kraPin', 'enterprise', 'archivedYears']);
  function sanitize(v, depth) {
    if (depth > 12 || v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(function (x) { return sanitize(x, depth + 1); });
    if (typeof v.toDate === 'function') return v;
    const out = {};
    Object.keys(v).forEach(function (k) {
      if (DROP_KEYS.has(k)) return;
      if (ZERO_KEYS.has(k) && typeof v[k] === 'number') { out[k] = 0; return; }
      out[k] = sanitize(v[k], depth + 1);
    });
    return out;
  }
  // Deployed in us-central1 like every other function here (the database is
  // in eur3, so this trigger crosses regions — harmless at this size).
  const publishPublicFarm = onDocumentWritten({ document: 'farms/{farmId}', region: 'us-central1' }, async (event) => {
    const after = event.data && event.data.after;
    const ref = db.collection('farmsPublic').doc(event.params.farmId);
    if (!after || !after.exists) { await ref.delete().catch(function () {}); return; }
    // Guests may now open only About the farm, Careers, Contact us and
    // Settings, so the public copy carries just what About needs (the
    // farm's story and which animals it keeps) — no flock, eggs, health,
    // feed, livestock or any other record. set() without merge replaces
    // the whole old public copy, so nothing from before lingers.
    const src = after.data() || {};
    const st = src.settings || {};
    const fsu = st.farmSetup || {};
    const clean = sanitize({
      settings: {
        about: st.about || {},
        language: st.language || 'en',
        farmSetup: { completed: !!fsu.completed, categories: fsu.categories || null, species: Array.isArray(fsu.species) ? fsu.species : null }
      }
    }, 0);
    if (clean.settings.farmSetup.categories === null) delete clean.settings.farmSetup.categories;
    if (clean.settings.farmSetup.species === null) delete clean.settings.farmSetup.species;
    clean.publicSnapshot = true;
    await ref.set(clean);
  });

  // ---- Push an app update -------------------------------------------------
  // After a new version has gone out, the owner / co-admin tells devices to
  // refresh. "Everyone" bumps meta/appUpdate (watched by every open app,
  // guests included); chosen people get their own appUpdateFor/{uid} doc
  // (each person can read only theirs). Either way the people also get a
  // phone notification, so apps that are closed hear about it too.
  const pushAppUpdate = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const d = request.data || {};
    const note = String(d.note || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const everyone = d.target !== 'some';
    const me = await db.collection('users').doc(auth.uid).get();
    const byName = (me.exists && (me.data().name || me.data().email)) || auth.token.email || 'Admin';
    const team = await db.collection('users').get();
    const known = {}; team.forEach(function (u) { known[u.id] = u.data(); });
    let uids;
    if (everyone) uids = Object.keys(known).filter(function (u) { return u !== auth.uid; });
    else {
      uids = Array.from(new Set((Array.isArray(d.uids) ? d.uids : []).map(String))).filter(function (u) { return known[u] && u !== auth.uid; }).slice(0, 200);
      if (!uids.length) throw new HttpsError('invalid-argument', 'Choose at least one team member.');
    }
    const stamp = { pushedAt: admin.firestore.FieldValue.serverTimestamp(), pushedAtMs: Date.now(), pushedBy: byName, note: note || null };
    if (everyone) await db.collection('meta').doc('appUpdate').set(Object.assign({ audience: 'everyone' }, stamp), { merge: true });
    else {
      const batch = db.batch();
      uids.forEach(function (u) { batch.set(db.collection('appUpdateFor').doc(u), stamp, { merge: true }); });
      await batch.commit();
    }
    const withPush = uids.filter(function (u) { return Array.isArray(known[u].fcmTokens) && known[u].fcmTokens.length; }).length;
    try {
      await sendUrgentPush(admin, db, uids, '🔄 Kenokip Farm has been updated', (note ? note + ' — ' : '') + 'Open the app and tap Refresh to get the latest version.', { urgency: 'normal', kind: 'app-update' });
    } catch (e) { logger.error('app update push failed', e); }
    const names = everyone ? 'everyone' : uids.map(function (u) { return known[u].name || known[u].email || u; }).join(', ');
    await audit(auth, 'app-update-pushed', 'To ' + names + (note ? ' · "' + note + '"' : ''));
    return { ok: true, people: uids.length, withPush: withPush, everyone: everyone };
  });

  return {
    triggers: { requestPasswordReset, sendTestEmail, sendTeamInvite, setPermissions, publishPublicFarm, pushAppUpdate },
    helpers: { audit, canManageSensors, getPerms, JOB_TITLES, MAIL_SECRETS, mailer, mailCreds: credsOf, allow, requireAdminLevel, requireOwner },
  };
};
