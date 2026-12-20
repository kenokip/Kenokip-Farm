// The owner's recovery tools against the emulators (never a real project):
// the staging restore drill (both disaster modes), the deployed-functions
// check, and the emergency account lock.
const path = require('path'); const fs = require('fs'); const os = require('os');
const root = path.join(__dirname, '..', '..');
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8181';
process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
const admin = require(path.join(root, 'functions', 'node_modules', 'firebase-admin'));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
(async () => {
  const app = admin.initializeApp({ projectId: 'demo-kenokip' }, 'tools-test'); const db = app.firestore();
  for (const c of await db.listCollections()) await db.recursiveDelete(c);
  const { drill } = require(path.join(root, 'tools', 'staging-drill.js'));
  let refused = false; try { await drill({ project: 'kenokip-farm', quiet: true }); } catch (e) { refused = /Refusing/.test(e.message); }
  ok(refused, 'drill refuses the real project');
  // Extra made-up records beyond the seed, including payroll history
  await db.collection('staffProfiles').doc('s1').set({ jobTitle: 'farmhand' });
  await db.collection('payrollEmployees').doc('p1').set({ name: 'Test' });
  for (let i = 0; i < 5; i++) await db.collection('payrollEmployees').doc('p1').collection('salaryHistory').doc('h' + i).set({ m: i });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drill-'));
  const r1 = await drill({ project: 'demo-kenokip', seed: true, quiet: true, out: path.join(tmp, 'a.md') });
  ok(r1.ok && r1.restore.status === 'complete' && r1.checks.length === 6, 'drill (sample deleted + damage): passed — backup ' + r1.backup.docs + ' records, restore ' + r1.restore.verified);
  const r2 = await drill({ project: 'demo-kenokip', wipe: true, quiet: true, out: path.join(tmp, 'b.md') });
  ok(r2.ok && r2.restore.status === 'complete', 'drill (every backed-up record deleted): passed — restore ' + r2.restore.verified + ' in ' + r2.restore.seconds.toFixed(1) + ' s');
  const md = fs.readFileSync(path.join(tmp, 'b.md'), 'utf8');
  ok(/PASSED/.test(md) && /payrollEmployees/.test(md) && /"status": "complete"/.test(md), 'drill writes a report with the log and the per-collection results');
  ok((await db.collection('payrollEmployees').doc('p1').collection('salaryHistory').get()).size === 5, 'after the wipe drill, sub-records are back');

  const { compare, deployedFrom, repoFunctions } = require(path.join(root, 'tools', 'check-deployed.js'));
  const repo = repoFunctions();
  ok(Object.keys(repo).length > 100 && repo.restoreBackup && repo.restoreBackup.kind === 'callable' && repo.weeklyBackup.kind === 'schedule', 'deploy check reads ' + Object.keys(repo).length + ' functions from the repository');
  const all = { result: Object.keys(repo).map(k => ({ id: k, region: 'us-central1', updateTime: '2026-12-19T10:00:00Z' })) };
  ok(compare(repo, deployedFrom(JSON.stringify(all))).ok, 'deploy check: everything deployed → match');
  const partial = { result: all.result.filter(f => f.id !== 'restoreBackup' && f.id !== 'dailyExport').concat([{ id: 'oldThing', region: 'us-central1' }]) };
  const c = compare(repo, deployedFrom(JSON.stringify(partial)));
  ok(!c.ok && c.missing.join() === 'dailyExport,restoreBackup' && c.extra.join() === 'oldThing', 'deploy check: names what is not deployed and what is left over');

  const auth = app.auth();
  const u = await auth.createUser({ email: 'stolen@test.local', password: 'secret123' });
  await db.doc('security/' + u.uid).set({ totpSecret: 'S', mfaRecovery: ['h'] });
  const { run } = require(path.join(root, 'tools', 'lock-account.js'));
  await run({ project: 'demo-kenokip', email: 'stolen@test.local' });
  const after = await auth.getUser(u.uid);
  const sec = (await db.doc('security/' + u.uid).get()).data();
  ok(after.disabled && after.tokensValidAfterTime && !sec.totpSecret && !sec.mfaRecovery, 'lock: account disabled, sessions revoked, authenticator cleared');
  ok((await db.collection('auditLog').where('action', '==', 'account-locked').get()).size === 1, 'lock: logged');
  await run({ project: 'demo-kenokip', email: 'stolen@test.local', unlock: true });
  ok(!(await auth.getUser(u.uid)).disabled, 'unlock: account enabled again');
  console.log(fails ? fails + ' failed' : 'All tool checks passed.');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
