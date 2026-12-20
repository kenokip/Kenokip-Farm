#!/usr/bin/env node
// Emergency lock for a compromised account (for example the owner's
// password or phone was stolen). Run it from a computer signed in with the
// owner's Google account — it does not need the app, so it works even when
// the attacker has changed things inside the app.
//
//   gcloud auth application-default login
//   cd functions && npm ci && cd ..
//   node tools/lock-account.js --project kenokip-farm --email <their email>
//   node tools/lock-account.js --project kenokip-farm --email <their email> --unlock
//
// Lock: disables the sign-in account, revokes every session (all phones and
// computers are signed out within the hour; the app signs them out at once),
// clears their authenticator and recovery codes so a stolen authenticator
// can't be reused, and writes a line to the change log.
// Unlock: enables the account again (set a new password from the Firebase
// console or the app's "Forgot password" first). Then follow
// docs/RECOVERY.md, "Compromised administrator account".
'use strict';
const path = require('path');

async function run(opts) {
  if (!opts.project || !opts.email) throw new Error('Usage: node tools/lock-account.js --project <firebase-project-id> --email <email> [--unlock]');
  const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));
  const app = admin.initializeApp({ projectId: opts.project }, 'lock-' + Date.now());
  const auth = app.auth(), db = app.firestore();
  const u = await auth.getUserByEmail(opts.email);
  const FieldValue = admin.firestore.FieldValue;
  if (opts.unlock) {
    await auth.updateUser(u.uid, { disabled: false });
    await db.collection('auditLog').add({ action: 'account-unlocked', detail: opts.email + ' enabled again from the emergency tool', uid: 'emergency-tool', atMs: Date.now(), at: new Date() });
    return { uid: u.uid, unlocked: true };
  }
  await auth.updateUser(u.uid, { disabled: true });
  await auth.revokeRefreshTokens(u.uid);
  await db.collection('users').doc(u.uid).set({ forceSignOutAtMs: Date.now() }, { merge: true });
  await db.collection('security').doc(u.uid).set({ totpSecret: FieldValue.delete(), totpPendingSecret: FieldValue.delete(), mfaRecovery: FieldValue.delete() }, { merge: true });
  await db.collection('users').doc(u.uid).set({ totpEnrolled: false }, { merge: true });
  await db.collection('auditLog').add({ action: 'account-locked', detail: opts.email + ' disabled and signed out everywhere from the emergency tool', uid: 'emergency-tool', atMs: Date.now(), at: new Date() });
  return { uid: u.uid, locked: true };
}

module.exports = { run };
if (require.main === module) {
  const a = {}; const all = process.argv.slice(2);
  all.forEach(function (x, i) { if (x.indexOf('--') === 0) a[x.slice(2)] = (all[i + 1] && all[i + 1].indexOf('--') !== 0) ? all[i + 1] : true; });
  run({ project: a.project, email: a.email, unlock: !!a.unlock })
    .then(function (r) { console.log(r.locked ? 'Locked ' + a.email + ': account disabled, every session revoked, authenticator cleared, logged. Next: docs/RECOVERY.md, "Compromised administrator account".' : 'Unlocked ' + a.email + '.'); process.exit(0); })
    .catch(function (e) { console.error('Failed: ' + (e && e.message || e)); process.exit(1); });
}
