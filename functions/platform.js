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

  function requireAuth(request) {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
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

  async function resetLink(email, continueUrl) {
    if (continueUrl) {
      try { return await admin.auth().generatePasswordResetLink(email, { url: continueUrl }); }
      catch (e) {
        // The app's address is not in Firebase Auth's authorized domains —
        // still send a working link, just without the "continue" button.
        logger.warn('reset link without continue URL', { code: e.code, continueUrl });
      }
    }
    return admin.auth().generatePasswordResetLink(email);
  }
  function cleanContinueUrl(u) {
    const s = String(u || '');
    return /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[^\s]*)?$/i.test(s) ? s.slice(0, 200) : null;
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
    const d = request.data || {};
    const clean = function (arr) { return Array.from(new Set((Array.isArray(arr) ? arr : []).filter(function (j) { return JOB_TITLES.indexOf(j) !== -1; }))); };
    const next = { sensorManage: clean(d.sensorManage), sensorView: clean(d.sensorView) };
    next.sensorManage.forEach(function (j) { if (next.sensorView.indexOf(j) === -1) next.sensorView.push(j); });
    const before = await getPerms();
    await db.collection('meta').doc('permissions').set(Object.assign({}, next, { updatedAtMs: Date.now(), updatedBy: auth.uid }), { merge: true });
    const lbl = function (a) { return a.length ? a.map(function (j) { return ROLE_LABELS[j] || j; }).join(', ') : 'nobody'; };
    await audit(auth, 'permissions-changed',
      'Manage sensors: ' + lbl(before.sensorManage) + ' → ' + lbl(next.sensorManage) + ' · View sensors: ' + lbl(before.sensorView) + ' → ' + lbl(next.sensorView));
    return { ok: true, permissions: next };
  });

  // ---- Public farm snapshot ------------------------------------------------
  // farms/kenokip (the full record) is now readable only by signed-in team
  // members. Guests read farmsPublic/kenokip instead: the same record with
  // money, buyers, customers and prices removed. Rebuilt on every save.
  const DROP_TOP = ['expenses', 'incomes', 'customers', 'trash', 'feedPlan'];
  const ZERO_KEYS = new Set(['cost', 'amount', 'saleAmount', 'acquisitionCost', 'price', 'unitPrice', 'pricePerUnit', 'totalCost', 'salePrice', 'fee']);
  const DROP_KEYS = new Set(['buyer', 'buyerPhone', 'customerId', 'customerName', 'phone', 'email', 'linkedExpenseId', 'linkedAcqExpenseId', 'linkedIncomeId', 'receiptUrl', 'mpesaRef', 'ownerPhone']);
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
  const publishPublicFarm = onDocumentWritten({ document: 'farms/{farmId}', region: 'us-central1' }, async (event) => {
    const after = event.data && event.data.after;
    const ref = db.collection('farmsPublic').doc(event.params.farmId);
    if (!after || !after.exists) { await ref.delete().catch(function () {}); return; }
    const data = Object.assign({}, after.data());
    DROP_TOP.forEach(function (k) { delete data[k]; });
    const clean = sanitize(data, 0);
    clean.publicSnapshot = true;
    await ref.set(clean);
  });

  return {
    triggers: { requestPasswordReset, sendTestEmail, sendTeamInvite, setPermissions, publishPublicFarm },
    helpers: { audit, canManageSensors, getPerms, JOB_TITLES },
  };
};
