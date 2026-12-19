#!/usr/bin/env node
// Emergency: the farm owner has lost BOTH their authenticator phone and
// their recovery codes, so they can't finish signing in. Run this on the
// owner's own computer. It needs the owner's Google account (the one that
// owns the Firebase project) — nobody else can run it.
//
//   gcloud auth application-default login      (sign in as the owner)
//   cd functions && npm install && cd ..
//   node tools/reset-mfa.js --project kenokip-farm --email owner@example.com
//
// What it does, and nothing else:
//   1. turns 2-step sign-in off for the farm (meta/securitySettings.mfaFor = 'off'),
//   2. removes the 2-step flag from every team member's sign-in token,
//   3. clears that ONE person's authenticator and recovery codes,
//   4. writes an entry in the activity log.
// The owner then signs in with the password, sets up the authenticator
// again, and turns 2-step sign-in back on in Settings → Team security.
'use strict';
const path = require('path');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));

const args = {}; process.argv.slice(2).forEach(function (a, i, all) { if (a.indexOf('--') === 0) args[a.slice(2)] = all[i + 1]; });
if (!args.project || !args.email) {
  console.error('Usage: node tools/reset-mfa.js --project <firebase-project-id> --email <the locked-out person\'s email>');
  process.exit(1);
}
(async function () {
  admin.initializeApp({ projectId: args.project });
  const db = admin.firestore();
  const user = await admin.auth().getUserByEmail(args.email);
  console.log('Project: ' + args.project + '\nPerson:  ' + user.email + ' (' + user.uid + ')');
  await db.collection('meta').doc('securitySettings').set({ mfaFor: 'off', mfaUpdatedAtMs: Date.now(), mfaUpdatedBy: 'tools/reset-mfa.js' }, { merge: true });
  let n = 0, pageToken;
  do {
    const page = await admin.auth().listUsers(1000, pageToken);
    for (const u of page.users) {
      const c = Object.assign({}, u.customClaims || {});
      if (c.mfaReq || c.mfa) { delete c.mfaReq; delete c.mfa; await admin.auth().setCustomUserClaims(u.uid, c); n++; }
    }
    pageToken = page.pageToken;
  } while (pageToken);
  const FV = admin.firestore.FieldValue;
  await db.collection('security').doc(user.uid).set({ totpSecret: FV.delete(), totpPendingSecret: FV.delete(), totpLastUsedStep: FV.delete(),
    mfaRecovery: FV.delete(), mfaFails: 0, mfaLockedUntil: null }, { merge: true });
  await db.collection('users').doc(user.uid).set({ totpEnrolled: false }, { merge: true });
  await db.collection('auditLog').add({ atMs: Date.now(), uid: null, email: null, role: null, jobTitle: null, action: 'mfa-emergency-reset',
    detail: '2-step sign-in turned off and authenticator cleared for ' + user.email + ' from the owner\'s computer', source: 'server' });
  console.log('Done. 2-step sign-in is off (' + n + ' sign-in tokens updated); ' + user.email + '\'s authenticator was cleared.\n' +
    'Sign in again, set up the authenticator in Settings → Your account, then turn 2-step sign-in back on.');
  process.exit(0);
})().catch(function (e) { console.error('Failed: ' + (e && e.message || e)); process.exit(1); });
