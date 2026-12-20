#!/usr/bin/env node
// Sign-in security drill on the TEST copy (staging Firebase project). It
// helps run the 10 checks in docs/drills/AUTH-DRILL.md and collects the
// server's own records as evidence. It never marks a check as passed by
// itself: people do the checks in the app, and this tool reports what the
// server recorded while they did. It refuses to touch the real farm.
//
//   gcloud auth application-default login      (the owner's Google account)
//   cd functions && npm ci && cd ..
//
//   node tools/auth-drill.js setup  --project kenokip-farm-staging-5c97d
//        Makes three test accounts (co-administrator, Financial Staff,
//        farmhand) with made-up names. Their one-time passwords are printed
//        on this screen only — not saved anywhere. Sign in with them on the
//        test copy of the app.
//   node tools/auth-drill.js report --project kenokip-farm-staging-5c97d --since 2026-12-21T08:00
//        Writes auth-drill-<project>-<time>.md with what the server recorded
//        since that time for each check, and flags any unexpected lockout.
//   node tools/auth-drill.js cleanup --project kenokip-farm-staging-5c97d
//        Deletes the test accounts again.
'use strict';
const path = require('path'), fs = require('fs'), crypto = require('crypto');
const { isTestProject } = require('./seed-staging.js');

const DRILL = [
  { key: 'co', name: 'Drill Co-admin', role: 'coadmin', jobTitle: null },
  { key: 'fin', name: 'Drill Finance', role: 'employee', jobTitle: 'financial' },
  { key: 'hand', name: 'Drill Farmhand', role: 'employee', jobTitle: 'farmhand' },
];

function args() {
  const a = { _: [] }; const all = process.argv.slice(2);
  all.forEach(function (x, i) {
    if (x.indexOf('--') === 0) a[x.slice(2)] = (all[i + 1] && all[i + 1].indexOf('--') !== 0) ? all[i + 1] : true;
    else if (i === 0 || all[i - 1].indexOf('--') !== 0) a._.push(x);
  });
  return a;
}
function password() { return crypto.randomBytes(12).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, 14) + '7a'; }

function open(project) {
  if (!isTestProject(project)) throw new Error('Refusing: "' + project + '" is not a test project. Give --project with an id that contains staging, test, demo or dev (never the real farm).');
  process.env.GCLOUD_PROJECT = project;
  const F = function (p) { return path.join(__dirname, '..', 'functions', p); };
  const admin = require(F('node_modules/firebase-admin'));
  const app = admin.initializeApp({ projectId: project }, 'authdrill-' + Date.now());
  return { admin, app, auth: app.auth(), db: app.firestore(), roleClaimsFor: require(F('mfa.js')).roleClaimsFor };
}

async function setup(opts) {
  const { auth, db, roleClaimsFor } = open(opts.project);
  const domain = String(opts.domain || 'example.test');
  const out = [];
  for (const d of DRILL) {
    const email = 'kf-drill-' + d.key + '@' + domain;
    let u;
    const pw = password();
    try { u = await auth.getUserByEmail(email); await auth.updateUser(u.uid, { password: pw, disabled: false }); }
    catch (e) { u = await auth.createUser({ email, password: pw }); }
    await auth.setCustomUserClaims(u.uid, await roleClaimsFor(db, d.role, d.jobTitle));
    await db.collection('users').doc(u.uid).set({ email, name: d.name, role: d.role, jobTitle: d.jobTitle, gender: 'unspecified', disabled: false, drill: true, createdAtMs: Date.now() }, { merge: true });
    out.push({ who: d.name, email, password: pw });
  }
  return out;
}

async function cleanup(opts) {
  const { auth, db } = open(opts.project);
  const snap = await db.collection('users').where('drill', '==', true).get();
  const gone = [];
  for (const doc of snap.docs) {
    try { await auth.deleteUser(doc.id); } catch (e) { /* already gone */ }
    await db.collection('users').doc(doc.id).delete();
    await db.collection('security').doc(doc.id).delete().catch(function () {});
    gone.push(doc.data().email);
  }
  return gone;
}

// The 10 checks, and the server records that show each one happened.
const CHECKS = [
  { n: 1, title: 'Owner sets up the authenticator', evidence: (E) => E.events.filter(e => e.kind === 'mfa-enrolled' && E.roleOf(e.uid) === 'administrator') },
  { n: 2, title: 'Co-administrator sets up the authenticator', evidence: (E) => E.events.filter(e => e.kind === 'mfa-enrolled' && E.roleOf(e.uid) === 'coadmin') },
  { n: 3, title: 'Ordinary employee signs in (no code asked)', evidence: (E) => E.logins.filter(l => l.role === 'employee' && l.jobTitle !== 'financial') },
  { n: 4, title: 'Wrong second factor is refused', evidence: (E) => E.events.filter(e => ['mfa-wrong-code', 'step-up-failed', 'mfa-locked'].indexOf(e.kind) >= 0) },
  { n: 5, title: 'Lost device: recovery code, or the owner resets the authenticator', evidence: (E) => E.events.filter(e => e.kind === 'recovery-code-used' || e.kind === 'mfa-reset') },
  { n: 6, title: 'Password reset', evidence: (E) => E.events.filter(e => e.kind === 'password-reset').concat(E.audits.filter(a => a.action === 'password-reset-requested')) },
  { n: 7, title: 'Unauthorised 2-step changes are refused', evidence: (E) => E.events.filter(e => e.kind === 'step-up-failed' || e.kind === 'mfa-policy'), manual: 'Also try, as the co-administrator: change "Who needs a code" and reset someone\'s authenticator. Both must be refused. A refused request leaves no record, so write down what the app showed.' },
  { n: 8, title: 'Sensitive money actions ask for confirmation', evidence: (E) => E.events.filter(e => e.kind === 'payout-pin-set' || e.kind === 'step-up-failed'), manual: 'Set a Payout PIN and change a payroll pay amount: the app must ask for the code (or password). Write down what happened.' },
  { n: 9, title: 'Session limit and re-entering the password', evidence: (E) => E.logins.filter(l => l.role === 'coadmin' || l.role === 'administrator'), manual: 'Confirm an action as the co-administrator more than 15 minutes after signing in: the app asks for the password again. The 12-hour limit is checked by the automated tests (a 12-hour wait is not practical).' },
  { n: 10, title: 'Roles are enforced', evidence: () => [], manual: 'As the farmhand: Payroll, Finance, Team and Settings must be unavailable. A forced request is refused by the server (automated tests: tests/rules, tests/unit/accountsec.test.js).' },
];

async function report(opts) {
  const { auth, db } = open(opts.project);
  const since = opts.since ? Date.parse(opts.since) : Date.now() - 24 * 3600 * 1000;
  if (!isFinite(since)) throw new Error('--since must be a date and time, like 2026-12-21T08:00');
  const users = {}; (await db.collection('users').get()).forEach(function (d) { users[d.id] = d.data(); });
  const roleOf = (uid) => (users[uid] || {}).role || null;
  const events = []; (await db.collection('accountEvents').where('atMs', '>=', since).get()).forEach(function (d) { events.push(d.data()); });
  const audits = []; (await db.collection('auditLog').where('atMs', '>=', since).get()).forEach(function (d) { audits.push(d.data()); });
  const logins = []; (await db.collection('accessLogs').where('at', '>=', new Date(since)).get()).forEach(function (d) { logins.push(d.data()); });
  const settings = (await db.collection('meta').doc('securitySettings').get()).data() || {};
  const E = { events, audits, logins, roleOf };
  const name = (uid, email) => (users[uid] && (users[uid].name || users[uid].email)) || email || uid || '—';
  const when = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

  // Unexpected lockouts: disabled accounts not locked on purpose, and code
  // locks for anyone.
  const disabled = [];
  for (const uid of Object.keys(users)) {
    try { const r = await auth.getUser(uid); if (r.disabled) disabled.push({ uid, locked: events.some(e => e.kind === 'account-locked' && e.uid === uid) }); } catch (e) { /* no sign-in account */ }
  }
  const unexpected = disabled.filter(d => !d.locked && !(users[d.uid] || {}).disabled);
  const codeLocks = events.filter(e => e.kind === 'mfa-locked');

  const L = [];
  L.push('# Sign-in security drill — ' + opts.project, '');
  L.push('- Report made: ' + when(Date.now()), '- Records since: ' + when(since), '- 2-step sign-in setting: **' + (settings.mfaFor || 'off') + '**', '');
  L.push('This report lists what the **server recorded**. It does not decide pass or fail: tick each check yourself once the app did what is expected (docs/drills/AUTH-DRILL.md).', '');
  for (const c of CHECKS) {
    const ev = c.evidence(E);
    L.push('## ' + c.n + '. ' + c.title, '');
    L.push(ev.length ? 'Server records (' + ev.length + '):' : 'No server record found for this check' + (c.manual ? '.' : ' — not done yet, or not recorded.'));
    ev.slice(0, 8).forEach(function (x) { L.push('- ' + when(x.atMs || (x.at && x.at.toMillis ? x.at.toMillis() : Date.now())) + ' · ' + (x.kind || x.action || (x.role ? 'sign-in' : '')) + ' · ' + name(x.uid, x.email) + (x.detail ? ' · ' + x.detail : '') + (x.device ? ' · ' + x.device : '')); });
    if (c.manual) L.push('', 'To check by hand: ' + c.manual);
    L.push('', '- [ ] Result as expected (tester): ________', '');
  }
  L.push('## Unexpected lockouts', '');
  L.push(unexpected.length ? '**Attention:** accounts switched off without a "Lock account" record: ' + unexpected.map(d => name(d.uid)).join(', ') : 'None: no account was switched off except by "Lock account".');
  L.push(codeLocks.length ? 'Code entry locked (15 minutes) for: ' + codeLocks.map(e => name(e.uid, e.email)).join(', ') + '. Expected only where wrong codes were typed on purpose.' : 'No code-entry locks.');
  L.push('', 'Wrong passwords never lock an account in this app (they are only recorded); Firebase itself may slow down many tries from one device for a while.', '');
  const file = opts.out || ('auth-drill-' + opts.project + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.md');
  fs.writeFileSync(file, L.join('\n'));
  return { file, events: events.length, logins: logins.length, unexpected: unexpected.length };
}

if (require.main === module) {
  const a = args();
  const cmd = a._[0];
  const go = cmd === 'setup' ? setup : cmd === 'report' ? report : cmd === 'cleanup' ? cleanup : null;
  if (!go || !a.project) { console.error('Usage: node tools/auth-drill.js setup|report|cleanup --project <test-project-id> [--since <date>]'); process.exit(2); }
  go(a).then(function (r) {
    if (cmd === 'setup') {
      console.log('\nTest accounts on ' + a.project + ' (passwords shown once, here only):\n');
      r.forEach(function (x) { console.log('  ' + x.who.padEnd(16) + ' ' + x.email.padEnd(32) + ' ' + x.password); });
      console.log('\nSign in with these on the test copy of the app. Delete them afterwards: node tools/auth-drill.js cleanup --project ' + a.project);
    } else if (cmd === 'report') {
      console.log('Report written: ' + r.file + ' (' + r.events + ' security events, ' + r.logins + ' sign-ins' + (r.unexpected ? ', ' + r.unexpected + ' UNEXPECTED LOCKOUT(S)' : '') + ')');
    } else console.log('Deleted test accounts: ' + (r.length ? r.join(', ') : 'none found'));
  }).catch(function (e) { console.error(e.message || e); process.exit(1); });
}
module.exports = { setup, report, cleanup, CHECKS, open };
