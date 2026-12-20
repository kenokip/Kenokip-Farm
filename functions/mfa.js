// 2-step sign-in: policy, entering a code, recovery codes, and the sign-in
// token flags. See mfaGate.js for how the check is applied everywhere.
//
// Who it covers (meta/securitySettings.mfaFor, set by the owner):
//   'off'     nobody (the default — nothing changes until the owner acts)
//   'owner'   the administrator
//   'admins'  administrator and co-administrators
//   'finance' administrator, co-administrators and Financial Staff
//
// It uses the same authenticator app the owner and Financial Staff already
// use for the Finance portal (security.js), so nothing new to install.
//
// Lost phone:
//   - anyone but the owner: the owner presses "Reset authenticator" on
//     their Team row; they set it up again at their next sign-in.
//   - the owner: one of the recovery codes printed at setup; or, from the
//     owner's own computer, tools/reset-mfa.js (see docs/MFA.md).
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const crypto = require('crypto');
const { sessionVerified } = require('./mfaGate');
const accountsec = require('./accountsec');

const LEVELS = ['off', 'owner', 'admins', 'finance'];
const MAX_FAILS = 5, LOCK_MS = 15 * 60 * 1000, KEEP_SESSIONS = 5;

function inScope(level, role, jobTitle) {
  if (level === 'owner') return role === 'administrator';
  if (level === 'admins') return role === 'administrator' || role === 'coadmin';
  if (level === 'finance') return role === 'administrator' || role === 'coadmin' || (role === 'employee' && jobTitle === 'financial');
  return false;
}
function hashCode(c) { return crypto.createHash('sha256').update(String(c).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex'); }
function newRecoveryCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.randomBytes(8);
  let s = ''; for (let i = 0; i < 8; i++) s += A[b[i] % A.length];
  return s.slice(0, 4) + '-' + s.slice(4);
}

// Claims for a role change or a new account: role and job, plus the
// 2-step flag if the current policy covers them. Proven sign-ins are
// dropped on a role change, so the person enters a code again. Used by
// roles.js, which loads before the rest of this file is set up.
async function roleClaimsFor(db, role, jobTitle) {
  const c = { role, jobTitle: jobTitle == null ? null : jobTitle };
  let level = 'off';
  try { const s = await db.collection('meta').doc('securitySettings').get(); level = s.exists && LEVELS.indexOf(s.data().mfaFor) >= 0 ? s.data().mfaFor : 'off'; } catch (e) { level = 'off'; }
  if (inScope(level, role, jobTitle)) c.mfaReq = true;
  return c;
}

module.exports = function (admin, db, platform, security) {
  const { audit } = platform;
  const SEC = (uid) => db.collection('security').doc(uid);
  const SETTINGS = db.collection('meta').doc('securitySettings');

  async function policy() {
    const s = await SETTINGS.get();
    const v = s.exists ? s.data().mfaFor : 'off';
    return LEVELS.indexOf(v) >= 0 ? v : 'off';
  }
  async function addVerifiedSession(uid, authTime) {
    const u = await admin.auth().getUser(uid);
    const c = Object.assign({}, u.customClaims || {});
    const list = (Array.isArray(c.mfa) ? c.mfa : []).filter(function (t) { return t !== authTime; });
    list.push(authTime);
    c.mfa = list.slice(-KEEP_SESSIONS);
    await admin.auth().setCustomUserClaims(uid, c);
  }

  function requireTeam(request) {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
    const r = request.auth.token.role;
    if (r !== 'administrator' && r !== 'coadmin' && r !== 'employee') throw new HttpsError('permission-denied', 'This account is not part of the farm team.');
    return request.auth;
  }

  // `opts.appOnly`: only an authenticator code counts (recovery codes are
  // for signing in, not for confirming an action).
  async function checkCode(auth, code, opts) {
    opts = opts || {};
    const ref = SEC(auth.uid);
    const snap = await ref.get();
    const d = snap.exists ? snap.data() : {};
    if (d.mfaLockedUntil && d.mfaLockedUntil > Date.now()) {
      throw new HttpsError('resource-exhausted', 'Too many wrong codes. Try again in ' + Math.ceil((d.mfaLockedUntil - Date.now()) / 60000) + ' minutes.');
    }
    const clean = String(code || '').trim();
    let used = null;
    if (/^\d{6}$/.test(clean.replace(/\s/g, ''))) {
      try { await security.verifyTotpForUid(auth.uid, clean); used = 'app'; } catch (e) { if (e.code === 'failed-precondition') throw e; }
    } else if (!opts.appOnly && /^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(clean)) {
      const h = hashCode(clean), list = Array.isArray(d.mfaRecovery) ? d.mfaRecovery : [];
      if (list.indexOf(h) >= 0) {
        await ref.set({ mfaRecovery: list.filter(function (x) { return x !== h; }) }, { merge: true });
        used = 'recovery';
      }
    }
    if (!used) {
      const fails = (d.mfaFails || 0) + 1;
      await ref.set(fails >= MAX_FAILS ? { mfaFails: 0, mfaLockedUntil: Date.now() + LOCK_MS } : { mfaFails: fails }, { merge: true });
      // A wrong code at sign-in comes after a right password: worth a line
      // in the owner's security events. (Confirming an action logs its own.)
      if (!opts.appOnly && fails < MAX_FAILS) {
        await accountsec.accountEvent('mfa-wrong-code', { uid: auth.uid, email: auth.token.email || null }, 'Wrong authenticator code at sign-in (' + fails + ' of ' + MAX_FAILS + ' before a 15-minute lock).', { severity: 'warn' });
      }
      if (fails >= MAX_FAILS) {
        await audit(auth, 'mfa-locked', 'Sign-in codes locked for 15 minutes after ' + MAX_FAILS + ' wrong codes');
        const to = auth.token.email ? [auth.token.email] : [];
        await accountsec.accountEvent('mfa-locked', { uid: auth.uid, email: auth.token.email || null }, MAX_FAILS + ' wrong authenticator codes in a row: code entry locked for 15 minutes.', {
          severity: 'bad', notify: Array.from(new Set(to.concat(await adminEmails()))),
          subject: 'Authenticator codes locked – Kenokip Farm',
          body: 'Someone signed in to the Kenokip Farm account ' + (auth.token.email || '') + ' with the right password, then typed ' + MAX_FAILS + ' wrong authenticator codes. Code entry is locked for 15 minutes. If this was not the account holder, change the password now; the owner can also lock the account in Settings → Team security.',
        });
      }
      throw new HttpsError('invalid-argument', 'That code is wrong or already used. Enter the current code from your app.');
    }
    await ref.set({ mfaFails: 0, mfaLockedUntil: null }, { merge: true });
    return used;
  }

  async function adminEmails() {
    try { const s = await db.collection('users').where('role', '==', 'administrator').get(); return s.docs.map(function (d) { return d.data().email; }).filter(Boolean); } catch (e) { return []; }
  }
  // A code typed at sign-in also counts as fresh proof for sensitive
  // actions in the next few minutes (see accountsec.js, step-up).
  async function startStepUpGrace(uid, authTime) {
    await SEC(uid).set({ stepUpUntilMs: Date.now() + accountsec.STEP_GRACE_MS, stepUpAuthTime: authTime }, { merge: true });
  }

  // What the app needs to decide whether to show the code screen.
  const getMfaStatus = onCall({ region: 'us-central1', mfaExempt: true }, async (request) => {
    const auth = requireTeam(request);
    const [lvl, sec, usr] = await Promise.all([policy(), SEC(auth.uid).get(), db.collection('users').doc(auth.uid).get()]);
    const d = sec.exists ? sec.data() : {};
    return { policy: lvl, required: auth.token.mfaReq === true, verified: sessionVerified(auth.token),
      enrolled: !!d.totpSecret || !!(usr.exists && usr.data().totpEnrolled), recoveryLeft: Array.isArray(d.mfaRecovery) ? d.mfaRecovery.length : 0 };
  });

  // Enter a code (authenticator or recovery) for THIS sign-in.
  const verifySignInMfa = onCall({ region: 'us-central1', mfaExempt: true }, async (request) => {
    const auth = requireTeam(request);
    if (auth.token.auth_time == null) throw new HttpsError('failed-precondition', 'Sign in again.');
    const used = await checkCode(auth, request.data && request.data.code);
    await addVerifiedSession(auth.uid, auth.token.auth_time);
    if (used === 'recovery') {
      const left = ((await SEC(auth.uid).get()).data().mfaRecovery || []).length;
      await audit(auth, 'mfa-recovery-code-used', left + ' recovery codes left');
      const to = auth.token.email ? [auth.token.email] : [];
      await accountsec.accountEvent('recovery-code-used', { uid: auth.uid, email: auth.token.email || null }, 'Signed in with a recovery code (' + left + ' left).', {
        severity: 'warn', request, notify: Array.from(new Set(to.concat(await adminEmails()))),
        subject: 'Recovery code used – Kenokip Farm',
        body: 'A one-time recovery code was used to sign in to the Kenokip Farm account ' + (auth.token.email || '') + '. ' + left + ' codes are left. If this was not the account holder, the owner should lock the account in Settings → Team security straight away.',
      });
    } else {
      await startStepUpGrace(auth.uid, auth.token.auth_time);
    }
    return { ok: true, refresh: true, usedRecovery: used === 'recovery' };
  });

  // New set of 8 one-time recovery codes (old ones stop working). Shown
  // once; only their hashes are kept.
  const createRecoveryCodes = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireTeam(request);
    const sec = await SEC(auth.uid).get();
    if (!sec.exists || !sec.data().totpSecret) throw new HttpsError('failed-precondition', 'Set up your authenticator app first.');
    // Always fresh proof: the code typed in the form, or a confirmation in
    // the last few minutes (step-up).
    if (request.data && request.data.code && !request.data.stepUp) request.data.stepUp = request.data.code;
    await accountsec.requireStepUp(request, 'make new recovery codes');
    const codes = []; for (let i = 0; i < 8; i++) codes.push(newRecoveryCode());
    await SEC(auth.uid).set({ mfaRecovery: codes.map(hashCode), mfaRecoveryAtMs: Date.now() }, { merge: true });
    await audit(auth, 'mfa-recovery-codes', 'New recovery codes created');
    return { codes };
  });

  // Owner turns 2-step sign-in on, widens or narrows it, or turns it off.
  // Always needs the owner's own current code, so the owner can't lock
  // themselves out: they've just proved their authenticator works, and
  // this sign-in is marked verified.
  const setMfaPolicy = onCall({ region: 'us-central1' }, async (request) => {
    if (!request.auth || request.auth.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the farm owner can change 2-step sign-in.');
    const auth = request.auth;
    const level = String((request.data && request.data.level) || '');
    if (LEVELS.indexOf(level) < 0) throw new HttpsError('invalid-argument', 'Unknown setting.');
    await checkCode(auth, request.data && request.data.code);
    await SETTINGS.set({ mfaFor: level, mfaUpdatedAtMs: Date.now(), mfaUpdatedBy: auth.uid }, { merge: true });
    const users = await db.collection('users').get();
    let covered = 0; const notEnrolled = [];
    for (const u of users.docs) {
      const ud = u.data();
      if (['administrator', 'coadmin', 'employee'].indexOf(ud.role) < 0) continue;
      let rec;
      try { rec = await admin.auth().getUser(u.id); } catch (e) { continue; }
      const c = Object.assign({}, rec.customClaims || {});
      if (!c.role) continue;
      const want = inScope(level, c.role, c.jobTitle);
      if (want) { covered++; if (!ud.totpEnrolled) notEnrolled.push(ud.name || ud.email || u.id); }
      if (!!c.mfaReq === want && u.id !== auth.uid) continue;
      if (want) c.mfaReq = true; else delete c.mfaReq;
      if (u.id === auth.uid) c.mfa = (Array.isArray(c.mfa) ? c.mfa : []).filter(function (t) { return t !== auth.token.auth_time; }).concat([auth.token.auth_time]).slice(-KEEP_SESSIONS);
      await admin.auth().setCustomUserClaims(u.id, c);
    }
    await audit(auth, 'mfa-policy', '2-step sign-in: ' + level + ' · ' + covered + ' people covered' + (notEnrolled.length ? ' · not set up yet: ' + notEnrolled.length : ''));
    await accountsec.accountEvent('mfa-policy', { uid: auth.uid, email: auth.token.email || null }, '2-step sign-in set to "' + level + '": ' + covered + ' people covered' + (notEnrolled.length ? ', ' + notEnrolled.length + ' not set up yet' : '') + '.', {
      severity: level === 'off' ? 'warn' : 'info', request, notify: await adminEmails(),
      subject: '2-step sign-in changed – Kenokip Farm',
      body: '2-step sign-in for Kenokip Farm was changed to "' + level + '" by ' + (auth.token.email || 'the owner') + '. If you did not do this, sign in and check Settings → Team security now.',
    });
    await startStepUpGrace(auth.uid, auth.token.auth_time);
    return { ok: true, level, covered, notEnrolled, refresh: true };
  });

  return { inScope, addVerifiedSession, checkCode, hashCode, startStepUpGrace,
    triggers: { getMfaStatus, verifySignInMfa, createRecoveryCodes, setMfaPolicy } };
};
module.exports.roleClaimsFor = roleClaimsFor;
module.exports.inScope = inScope;
