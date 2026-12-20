// Account security: confirming sensitive actions ("step-up"), the account
// security event log, failed sign-in reports, new-device alerts, and the
// owner's "lock this account" for a compromised login. See docs/MFA.md.
//
// Step-up. A sensitive action (changing someone's role, a PIN, a security
// setting, a payment setting, …) needs fresh proof that the person at the
// keyboard is the account holder, not just an open session:
//   - someone with an authenticator app: the current 6-digit code. Wrong
//     codes count toward the same 5-tries lock as the sign-in code.
//   - someone without one: a sign-in (password) in the last 15 minutes.
// After a success, further sensitive actions in the same sign-in need no
// new proof for 5 minutes. The app asks for the code or password itself
// when a function answers with details.reason === 'step-up' and retries.
//
// Session age. Covered roles (owner, co-administrators, Financial Staff)
// must sign in again after 12 hours, whatever the activity; see
// mfaGate.js (functions), firestore.rules / storage.rules (sessionFresh())
// and the app's timer.
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { claimOnce, eventKey } = require('./once');
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const logger = require('firebase-functions/logger');
const crypto = require('crypto');
const { describeDevice } = require('./deviceInfo');

const STEP_GRACE_MS = 5 * 60 * 1000;
const RECENT_SIGNIN_S = 15 * 60;
const KEEP_DEVICES = 15;
const FAIL_EVENT_AT = [5, 10, 25, 50];
const FAIL_EMAIL_AT = 10;
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

let cfg = null; // set by the module function below (index.js), or by tests

function clientOf(request) {
  const raw = (request && request.rawRequest) || {};
  const h = raw.headers || {};
  const fwd = String(h['x-forwarded-for'] || '').split(',')[0].trim();
  const ua = h['user-agent'] || null;
  return { ip: raw.ip || fwd || null, ua, device: describeDevice(ua) };
}
// Owner, co-administrators and Financial Staff: the accounts that can see
// or move money and change the team. Shorter sessions, new-device emails.
function sensitiveRole(token) {
  if (!token) return false;
  return token.role === 'administrator' || token.role === 'coadmin' || (token.role === 'employee' && token.jobTitle === 'financial');
}

async function ownerEmails() {
  const out = [];
  const s = await cfg.db.collection('users').where('role', '==', 'administrator').get();
  s.forEach(function (d) { if (d.data().email) out.push(d.data().email); });
  return out;
}

// One line in accountEvents (administrators read it in Settings → Team
// security; only functions write it). `notify` lists who gets an email
// about it — sent by onAccountEvent below, so the functions writing events
// don't each need the mail secrets.
async function accountEvent(kind, who, detail, opts) {
  opts = opts || {};
  try {
    const c = opts.request ? clientOf(opts.request) : {};
    await cfg.db.collection('accountEvents').add({
      atMs: Date.now(),
      kind: String(kind).slice(0, 40),
      uid: (who && who.uid) || null,
      email: (who && who.email) || null,
      byUid: opts.byUid || null,
      detail: String(detail || '').slice(0, 300),
      severity: opts.severity || 'info', // 'info' | 'warn' | 'bad'
      device: opts.device || c.device || null,
      ip: opts.ip || c.ip || null,
      notify: Array.isArray(opts.notify) && opts.notify.length ? { to: opts.notify.slice(0, 10), subject: String(opts.subject || 'Account security – Kenokip Farm').slice(0, 150), body: String(opts.body || detail || '').slice(0, 1500) } : null,
    });
  } catch (e) { logger.error('accountEvent write failed', e); }
}

// Throws an HttpsError the app understands when fresh proof is needed.
// `what` is shown to the person ("change Mary's role").
async function requireStepUp(request, what) {
  if (!cfg) throw new HttpsError('internal', 'The security check is not ready. Try again.');
  const auth = request.auth;
  if (!auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const ref = cfg.db.collection('security').doc(auth.uid);
  const snap = await ref.get();
  const d = snap.exists ? snap.data() : {};
  const at = auth.token.auth_time == null ? null : auth.token.auth_time;
  if (d.stepUpUntilMs && d.stepUpUntilMs > Date.now() && at != null && d.stepUpAuthTime === at) return 'grace';
  const given = request.data && request.data.stepUp != null ? String(request.data.stepUp).trim() : '';
  if (d.totpSecret) {
    if (!given) throw new HttpsError('failed-precondition', 'Enter the code from your authenticator app to confirm: ' + what + '.', { reason: 'step-up', kind: 'code', what });
    try { await cfg.mfa.checkCode(auth, given, { appOnly: true }); }
    catch (e) {
      if (e && e.code === 'invalid-argument') {
        await accountEvent('step-up-failed', { uid: auth.uid, email: auth.token.email }, 'Wrong confirmation code for: ' + what, { severity: 'warn', request });
        throw new HttpsError('permission-denied', 'That code is wrong or already used. Enter the current code from your app.', { reason: 'step-up', kind: 'code', what, wrong: true });
      }
      throw e; // locked after too many wrong codes, etc.
    }
  } else {
    const nowS = Math.floor(Date.now() / 1000);
    if (at == null || nowS - at > RECENT_SIGNIN_S) throw new HttpsError('failed-precondition', 'Enter your password again to confirm: ' + what + '.', { reason: 'step-up', kind: 'password', what });
  }
  await ref.set({ stepUpUntilMs: Date.now() + STEP_GRACE_MS, stepUpAuthTime: at }, { merge: true });
  return 'ok';
}

module.exports = function (admin, db, platform, security, mfa) {
  cfg = { admin, db, platform, security, mfa };
  const { audit, allow, mailer, mailCreds, MAIL_SECRETS } = platform;

  function requireOwner(request) {
    if (!request.auth || request.auth.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the farm owner can do this.');
    return request.auth;
  }

  // The app reports a wrong password (Firebase itself never tells the
  // backend). Anyone can call this, so: the answer is always the same
  // (it never reveals whether the email has an account), each IP is
  // limited, and nothing is ever locked by it — it only records and alerts.
  // Entries say "reported by the app": someone bypassing the app is not
  // seen here (Firebase still slows them down itself).
  const reportSignInFailure = onCall({ region: 'us-central1', mfaExempt: true }, async (request) => {
    const email = String((request.data && request.data.email) || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) return { ok: true };
    const c = clientOf(request);
    if (!(await allow('signinfail-ip:' + (c.ip || 'unknown'), 40, 60 * 60 * 1000))) return { ok: true };
    const day = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10); // Nairobi day
    const ref = db.collection('signInFailures').doc(sha(email + '|' + day));
    const count = await db.runTransaction(async function (tx) {
      const s = await tx.get(ref);
      const n = (s.exists ? s.data().count || 0 : 0) + 1;
      tx.set(ref, { count: n, day, lastAtMs: Date.now(), expireAtMs: Date.now() + 3 * 24 * 3600 * 1000 }, { merge: true });
      return n;
    });
    if (FAIL_EVENT_AT.indexOf(count) < 0) return { ok: true };
    let user;
    try { user = await admin.auth().getUserByEmail(email); } catch (e) { return { ok: true }; }
    const role = (user.customClaims || {}).role;
    if (['administrator', 'coadmin', 'employee'].indexOf(role) < 0) return { ok: true };
    const notify = count === FAIL_EMAIL_AT ? Array.from(new Set((await ownerEmails()).concat([email]))) : null;
    await accountEvent('signin-failures', { uid: user.uid, email }, count + ' wrong passwords today for this account (reported by the app). Last from ' + (c.device || 'an unknown device') + '.', {
      severity: count >= FAIL_EMAIL_AT ? 'bad' : 'warn', request, notify,
      subject: 'Many wrong passwords – Kenokip Farm',
      body: 'Someone has typed a wrong password ' + count + ' times today for the Kenokip Farm account ' + email + '. If it was not you, nothing needs to be done right away (the password was not accepted), but consider changing it, and the farm owner can review this in Settings → Team security.',
    });
    return { ok: true };
  });

  // Called by the app after each sign-in (with the location, see logAccess
  // in roles.js): remembers this device and warns about a new one.
  async function noteDevice(auth, request, deviceId) {
    if (!deviceId || !/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) return { newDevice: false };
    const h = sha(auth.uid + '|' + deviceId).slice(0, 32);
    const ref = db.collection('security').doc(auth.uid);
    const c = clientOf(request);
    const res = await db.runTransaction(async function (tx) {
      const s = await tx.get(ref);
      const list = s.exists && Array.isArray(s.data().devices) ? s.data().devices : [];
      const known = list.find(function (x) { return x.h === h; });
      const next = list.filter(function (x) { return x.h !== h; });
      next.push({ h, device: c.device || null, firstMs: known ? known.firstMs : Date.now(), lastMs: Date.now() });
      next.sort(function (a, b) { return b.lastMs - a.lastMs; });
      tx.set(ref, { devices: next.slice(0, KEEP_DEVICES) }, { merge: true });
      return { isNew: !known, first: list.length === 0 };
    });
    if (res.isNew && !res.first) {
      const sens = sensitiveRole(auth.token);
      await accountEvent('new-device', { uid: auth.uid, email: auth.token.email }, 'Signed in on a new device: ' + (c.device || 'unknown device') + '.', {
        severity: sens ? 'warn' : 'info', request,
        notify: sens && auth.token.email ? [auth.token.email] : null,
        subject: 'New sign-in to your Kenokip Farm account',
        body: 'Your Kenokip Farm account (' + auth.token.email + ') was just used to sign in on a device it has not used before: ' + (c.device || 'unknown device') + ', at ' + new Date().toLocaleString('en-GB', { timeZone: 'Africa/Nairobi' }) + ' (Nairobi time). If this was you, there is nothing to do. If not, change your password now and tell the farm owner.',
      });
    }
    return { newDevice: res.isNew && !res.first };
  }

  // The owner locks a compromised account in one step: sign-in disabled,
  // every session ended, its authenticator, recovery codes and Finance PINs
  // cleared. To give it back: enable it on the Team page, send a reset
  // link ("Send reset link"), and they set up the authenticator again.
  const lockAccount = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireOwner(request);
    const uid = String((request.data && request.data.uid) || '');
    if (!uid) throw new HttpsError('invalid-argument', 'Which account?');
    if (uid === auth.uid) throw new HttpsError('invalid-argument', "You can't lock your own account here. See docs/MFA.md, 'Owner account compromised'.");
    let rec;
    try { rec = await admin.auth().getUser(uid); } catch (e) { throw new HttpsError('not-found', 'That account no longer exists.'); }
    if ((rec.customClaims || {}).role === 'administrator') throw new HttpsError('permission-denied', "The owner's account can't be locked here.");
    await requireStepUp(request, 'lock ' + (rec.email || 'this account'));
    const FV = admin.firestore.FieldValue;
    await admin.auth().updateUser(uid, { disabled: true });
    await admin.auth().revokeRefreshTokens(uid);
    await db.collection('users').doc(uid).set({ disabled: true, forceSignOutAtMs: Date.now(), totpEnrolled: false }, { merge: true });
    await db.collection('security').doc(uid).set({ totpSecret: FV.delete(), totpPendingSecret: FV.delete(), totpLastUsedStep: FV.delete(), mfaRecovery: FV.delete(), financePinHash: FV.delete(), payoutPinHash: FV.delete(), devices: FV.delete() }, { merge: true });
    const reason = String((request.data && request.data.reason) || '').slice(0, 200);
    await audit(auth, 'account-locked', (rec.email || uid) + (reason ? ' · ' + reason : ''));
    await accountEvent('account-locked', { uid, email: rec.email || null }, 'Locked by the owner' + (reason ? ': ' + reason : '') + '. Sign-in disabled, sessions ended, authenticator and PINs cleared.', {
      severity: 'bad', byUid: auth.uid, request,
      notify: rec.email ? [rec.email] : null,
      subject: 'Your Kenokip Farm account has been locked',
      body: 'The farm owner has locked your Kenokip Farm account (' + rec.email + ') to keep it safe. You have been signed out everywhere. Speak to the owner to get access back.',
    });
    return { ok: true };
  });

  // Sends the emails attached to account events.
  const onAccountEvent = onDocumentCreated({ document: 'accountEvents/{id}', region: 'us-central1', secrets: MAIL_SECRETS }, async (event) => {
    const d = event.data && event.data.data();
    if (!d || !d.notify || !Array.isArray(d.notify.to)) return;
    if (!(await claimOnce(db, eventKey(event)))) return;
    const results = [];
    for (const to of d.notify.to) {
      try {
        const r = await mailer.send(mailCreds(), to, mailer.templates.notification({ subject: d.notify.subject, title: d.notify.subject, body: d.notify.body }), 'security-alert');
        results.push(r.status);
      } catch (e) { results.push('failed'); logger.error('security alert email failed', e); }
    }
    await event.data.ref.set({ notifyResult: results.join(','), notifiedAtMs: Date.now() }, { merge: true });
  });

  module.exports.noteDevice = noteDevice;
  return { accountEvent, requireStepUp, noteDevice, sensitiveRole, triggers: { reportSignInFailure, lockAccount, onAccountEvent } };
};

module.exports.requireStepUp = requireStepUp;
module.exports.accountEvent = accountEvent;
module.exports.sensitiveRole = sensitiveRole;
module.exports.clientOf = clientOf;
module.exports.STEP_GRACE_MS = STEP_GRACE_MS;
module.exports.RECENT_SIGNIN_S = RECENT_SIGNIN_S;
