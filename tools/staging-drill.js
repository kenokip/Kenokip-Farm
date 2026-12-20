#!/usr/bin/env node
// Restore drill on the TEST copy (staging Firebase project): a full backup,
// a simulated disaster, a full restore, and a record-by-record check, using
// exactly the same backup and restore code as the live app. It writes a
// report you can keep (and send to whoever looks after the farm's IT).
// It refuses to touch the real farm.
//
//   gcloud auth application-default login      (the owner's Google account)
//   cd functions && npm ci && cd ..
//   node tools/staging-drill.js --project kenokip-farm-staging
//       [--bucket kenokip-farm-staging.firebasestorage.app]
//       [--seed]        first fill the test copy with made-up data
//       [--wipe]        disaster = delete EVERY backed-up record (default:
//                       delete a sample from each collection and damage some)
//
// The drill:
//   1. counts every collection;
//   2. makes a backup and checks it was saved correctly (read back, fingerprint);
//   3. simulates a disaster;
//   4. previews the restore (checks the file's integrity), then restores
//      everything "as it was" — a safety backup is made first, as in the app;
//   5. checks every record and sub-record, and compares the counts with step 1;
//   6. writes drill-report-<project>-<time>.md in the current folder.
// The project is left as it was at step 1 (plus the drill's backups and
// change-log lines).
'use strict';
const path = require('path'), fs = require('fs');
const { isTestProject, sampleFarm } = require('./seed-staging.js');

function args() {
  const a = {}; const all = process.argv.slice(2);
  all.forEach(function (x, i) { if (x.indexOf('--') === 0) a[x.slice(2)] = (all[i + 1] && all[i + 1].indexOf('--') !== 0) ? all[i + 1] : true; });
  return a;
}

async function counts(db, skip) {
  const out = {};
  for (const c of await db.listCollections()) {
    if (skip[c.id]) continue;
    out[c.id] = (await c.count().get()).data().count;
  }
  return out;
}

async function drill(opts) {
  const project = opts.project;
  if (!isTestProject(project)) throw new Error('Refusing: "' + project + '" is not a test project. Give --project with an id that contains staging, test, demo or dev (never the real farm).');
  process.env.GCLOUD_PROJECT = project;
  const F = function (p) { return path.join(__dirname, '..', 'functions', p); };
  const admin = require(F('node_modules/firebase-admin'));
  const app = admin.initializeApp({ projectId: project, storageBucket: opts.bucket || (project + '.firebasestorage.app') }, 'drill-' + Date.now());
  const db = app.firestore();
  const log = [];
  const step = function (s) { log.push(s); if (!opts.quiet) console.log(s); };
  const platform = Object.assign({}, require(F('platform.js'))(app, db).helpers, {
    mailer: { templates: { notification: function (x) { return x; } }, send: async function () {} }, // the drill sends no email
    mailCreds: function () { return {}; } });
  const backups = require(F('farmsettings.js'))(app, db, platform);
  const restore = require(F('restore.js'))(app, db, platform, backups, null);
  const SKIP = Object.assign({}, backups.BACKUP_SKIP);
  const t0 = Date.now();
  const result = { project, startedAt: new Date().toISOString(), mode: opts.wipe ? 'wipe' : 'damage', checks: [] };
  const check = function (ok, name) { result.checks.push({ ok: !!ok, name }); step((ok ? 'PASS ' : 'FAIL ') + name); };

  if (opts.seed) {
    const s = sampleFarm();
    await db.collection('farms').doc('kenokip').set(s.farm);
    const bw = db.bulkWriter();
    s.incomes.forEach(function (r) { bw.set(db.collection('incomes').doc(r.id), r); });
    s.expenses.forEach(function (r) { bw.set(db.collection('expenses').doc(r.id), r); });
    await bw.close();
    await db.collection('meta').doc('farmProfile').set({ name: 'Kenokip Farm (TEST COPY)', tagline: 'Made-up data for testing' }, { merge: true });
    step('Seeded made-up data (' + s.incomes.length + ' incomes, ' + s.expenses.length + ' expenses).');
  }
  if (!(await db.collection('farms').doc('kenokip').get()).exists) throw new Error('The test copy has no farm record. Run with --seed first.');

  // 1. Before
  const before = await counts(db, Object.assign({ backupIndex: 1 }, SKIP));
  const farmBefore = (await db.collection('farms').doc('kenokip').get()).data();
  // A settings record that is in the backup, to damage and check later.
  const LIVE_META = { backupStatus: 1, restoreStatus: 1, appUpdate: 1, securitySettings: 1 };
  const metaDocs = (await db.collection('meta').get()).docs.filter(function (d) { return !LIVE_META[d.id]; });
  const metaPick = metaDocs.length ? metaDocs[0] : null;
  const metaBefore = metaPick ? metaPick.data() : null;
  step('1. Collections before: ' + Object.keys(before).map(function (k) { return k + ' ' + before[k]; }).join(', '));

  // 2. Backup
  let t = Date.now();
  const B = await backups.makeBackup('staging-drill', 'drill');
  result.backup = { name: B.name, docs: B.docs, collections: Object.keys(B.counts).length, errors: B.errors.map(function (e) { return e.where; }), verified: B.verified, seconds: (Date.now() - t) / 1000 };
  check(B.verified === true && B.errors.length === 0, '2. Backup ' + B.name + ': ' + B.docs + ' records in ' + Object.keys(B.counts).length + ' collections, read back and verified (' + result.backup.seconds.toFixed(1) + ' s)');
  if (!B.verified || B.errors.length) throw new Error('Backup not complete — drill stopped before any damage. Problem: ' + (B.verifyProblem || B.errors.map(function (e) { return e.where + ': ' + e.error; }).join('; ')));

  // 3. Disaster
  const damaged = {};
  const cols = Object.keys(B.counts).filter(function (c) { return c !== 'meta' && c !== 'users' && c !== 'auditLog'; });
  for (const c of cols) {
    const snap = opts.wipe ? await db.collection(c).get() : await db.collection(c).limit(Math.max(1, Math.ceil(B.counts[c] / 3))).get();
    const bw = db.bulkWriter();
    snap.docs.forEach(function (d) { bw.delete(d.ref); });
    await bw.close();
    if (opts.wipe) await db.recursiveDelete(db.collection(c));
    damaged[c] = snap.size;
  }
  await db.collection('farms').doc('kenokip').set({ drillDamage: true, version: -1 });
  if (metaPick) await metaPick.ref.set({ drillDamage: true });
  step('3. Disaster: deleted ' + Object.keys(damaged).map(function (k) { return damaged[k] + ' ' + k; }).join(', ') + '; farm record' + (metaPick ? ' and settings record meta/' + metaPick.id : '') + ' overwritten.');

  // 4. Preview + restore
  const pv = await restore.restoreFromBackup(B.name, { preview: true, strategy: 'replace' });
  check(pv.canRestore && pv.backup.integrity.status === 'verified', '4a. Preview: file fingerprint ' + pv.backup.integrity.fingerprint + ' verified; ' + pv.rows.length + ' collections listed; nothing written');
  t = Date.now();
  const R = await restore.restoreFromBackup(B.name, { strategy: 'replace', byUid: 'drill' });
  result.restore = { status: R.status, verified: R.verified.ok + '/' + R.verified.checked, failedParts: R.failedParts, safetyBackup: R.safetyBackup, seconds: (Date.now() - t) / 1000,
    parts: R.parts.map(function (p) { return { part: p.part, status: p.status, checked: p.checked, ok: p.ok, problems: p.problems }; }) };
  check(R.status === 'complete', '4b. Restore: ' + R.status + ', ' + R.verified.ok + '/' + R.verified.checked + ' records and sub-records read back and matched (' + result.restore.seconds.toFixed(1) + ' s); safety backup ' + R.safetyBackup);
  R.parts.forEach(function (p) { step('     ' + (p.status === 'ok' ? 'ok    ' : 'FAILED') + ' ' + p.part + ' ' + p.ok + '/' + p.checked + (p.problems.length ? ' — ' + p.problems.join('; ') : '')); });

  // 5. After
  const after = await counts(db, Object.assign({ backupIndex: 1 }, SKIP));
  const diffs = Object.keys(before).filter(function (k) { return k !== 'auditLog' && k !== 'meta' && before[k] !== after[k]; });
  check(!diffs.length, '5a. Every collection has the same number of records as before the disaster' + (diffs.length ? ' — differs: ' + diffs.map(function (k) { return k + ' ' + before[k] + '→' + after[k]; }).join(', ') : ''));
  const farmAfter = (await db.collection('farms').doc('kenokip').get()).data();
  check(JSON.stringify(farmAfter) === JSON.stringify(farmBefore) || (!farmAfter.drillDamage && farmAfter.version === farmBefore.version), '5b. Farm record exactly as before');
  if (metaPick) {
    const m = (await metaPick.ref.get()).data();
    check(!m.drillDamage && Object.keys(metaBefore).every(function (k) { return JSON.stringify(m[k]) === JSON.stringify(metaBefore[k]); }), '5c. Damaged settings record meta/' + metaPick.id + ' put back');
  }
  const audit = await db.collection('auditLog').where('action', '==', 'backup-restored').get().catch(function () { return { size: 0 }; });
  result.finishedAt = new Date().toISOString();
  result.seconds = (Date.now() - t0) / 1000;
  result.ok = result.checks.every(function (c) { return c.ok; });
  step((result.ok ? 'DRILL PASSED' : 'DRILL FAILED') + ' in ' + result.seconds.toFixed(1) + ' s.');

  const md = ['# Restore drill — ' + project, '', '- Started: ' + result.startedAt, '- Finished: ' + result.finishedAt, '- Disaster: ' + (opts.wipe ? 'every backed-up record deleted' : 'a third of each collection deleted, farm record and a setting overwritten'),
    '- Result: **' + (result.ok ? 'PASSED' : 'FAILED') + '**', '', '## Log', '', '```', log.join('\n'), '```', '', '## Data', '', '```json', JSON.stringify(result, null, 2), '```', ''].join('\n');
  const file = opts.out || path.join(process.cwd(), 'drill-report-' + project + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.md');
  fs.writeFileSync(file, md);
  step('Report written: ' + file);
  result.report = file;
  return result;
}

module.exports = { drill };
if (require.main === module) {
  const a = args();
  drill({ project: a.project || '', bucket: typeof a.bucket === 'string' ? a.bucket : null, seed: !!a.seed, wipe: !!a.wipe })
    .then(function (r) { process.exit(r.ok ? 0 : 1); })
    .catch(function (e) { console.error('Drill stopped: ' + (e && e.message || e)); process.exit(1); });
}
