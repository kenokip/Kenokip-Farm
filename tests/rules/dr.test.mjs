// Disaster-recovery checks beyond the basic drill (restore.test.mjs):
// large collections, a collection that fails to restore, damaged or changed
// backup files, unauthorised restore attempts, the one-at-a-time lock, the
// live 2-step sign-in level, backups from another project, failure emails,
// interrupted backups/restores, and safe retention. Runs against the
// Firestore and Storage emulators only — never a real project. Every
// failure here is a real error from the emulator, not a simulated result.
import { createRequire } from 'module';
import crypto from 'crypto';
import zlib from 'zlib';
const require = createRequire(new URL('../../functions/package.json', import.meta.url));
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8181';
process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199';
process.env.GCLOUD_PROJECT = 'demo-kenokip';
require('./mfaGate.js').install(); // as in index.js: every callable passes the 2-step sign-in gate
const admin = require('firebase-admin');
const app = admin.initializeApp({ projectId: 'demo-kenokip', storageBucket: 'demo-kenokip.appspot.com' }, 'dr-test');
const db = app.firestore();
const bucket = app.storage().bucket();
let fails = 0;
const ok = (c, name) => { if (c) console.log('PASS ' + name); else { fails++; console.log('FAIL ' + name); } };
const t0 = Date.now();

async function wipe() {
  for (const c of await db.listCollections()) await db.recursiveDelete(c);
  const [files] = await bucket.getFiles({ prefix: 'backups/' });
  for (const f of files) await f.delete().catch(() => {});
}
await wipe();

// ---- Platform: the real helpers (audit log, owner check), with email captured
const sent = [];
const realPlatform = require('./platform.js')(app, db).helpers;
const mailer = { templates: { notification: (x) => x }, send: async (creds, to, tpl, kind) => { sent.push({ to, subject: tpl.subject, body: tpl.body, kind }); } };
const platform = Object.assign({}, realPlatform, { mailer, mailCreds: () => ({}) });
const backups = require('./farmsettings.js')(app, db, platform);
const security = require('./security.js')(app, db, require('./financeGuard.js')(app, db).helpers, {});
const restore = require('./restore.js')(app, db, platform, backups, security);
const audits = async () => (await db.collection('auditLog').get()).docs.map(d => d.data());
const N = Math.floor(Date.now() / 1000) - 3600; // a sign-in an hour ago (12-hour limit)
const OWNER = { uid: 'owner1', token: { role: 'administrator', auth_time: N + 100 } };
const call = (auth, data) => restore.triggers.restoreBackup.run({ auth, data, rawRequest: { headers: {} } });
async function refusedWith(p, re) { try { await p; return false; } catch (e) { return re.test(e.message) || re.test(e.code || ''); } }

// ---- A farm with large collections ------------------------------------------
await db.collection('users').doc('owner1').set({ role: 'administrator', email: 'owner@example.test', name: 'Owner' });
await db.collection('farms').doc('kenokip').set({ version: 3, flock: [{ id: 'f1', count: 400 }], settings: { eggPrice: 15 } });
await db.collection('meta').doc('securitySettings').set({ deleteWho: 'admins', mfaFor: 'off' });
const BIG = 3200, EMP = 4, HIST = 150;
let bw = db.bulkWriter();
for (let i = 0; i < BIG; i++) bw.set(db.collection('attendance').doc('a' + String(i).padStart(5, '0')), { uid: 'u' + (i % 9), date: '2026-1' + (i % 2) + '-01', minutes: 480 + (i % 30) });
for (let i = 0; i < 700; i++) bw.set(db.collection('incomes').doc('in' + i), { amount: 100 + i, cat: 'Eggs' });
for (let e = 0; e < EMP; e++) {
  bw.set(db.collection('payrollEmployees').doc('pe' + e), { name: 'Worker ' + e, basic: 12000 + e });
  for (let h = 0; h < HIST; h++) bw.set(db.collection('payrollEmployees').doc('pe' + e).collection('salaryHistory').doc('h' + h), { month: h, amount: 12000 });
}
await bw.close();

// ---- 1. Complete backup with many collections -------------------------------
let t = Date.now();
const B = await backups.makeBackup('dr-test', 'owner1');
const backupSecs = (Date.now() - t) / 1000;
ok(B.errors.length === 0 && B.verified === true, 'complete backup of ' + B.docs + ' records in ' + Object.keys(B.counts).length + ' collections, verified (' + backupSecs.toFixed(1) + ' s)');
ok(B.counts.attendance === BIG && B.counts.incomes === 700, 'large collection copied in full (' + B.counts.attendance + ' attendance records)');
const idx = (await db.collection('backupIndex').doc(B.name.replace('backups/', '')).get()).data();
const [buf0] = await bucket.file(B.name).download();
ok(idx && idx.sha256 === crypto.createHash('sha256').update(buf0).digest('hex'), 'backup fingerprint (SHA-256) recorded in the server-only backup list and matches the stored file');
const st0 = (await db.collection('meta').doc('backupStatus').get()).data();
ok(st0.appBackupAttempt && st0.appBackupAttempt.finishedAtMs >= st0.appBackupAttempt.startedAtMs, 'backup attempt logged with start and finish');

// ---- 2. Preview shows date, time and collections; integrity checked ----------
const pv = await call(OWNER, { name: B.name, mode: 'preview', strategy: 'replace' });
ok(pv.backup.createdAt && pv.backup.integrity.status === 'verified' && pv.canRestore === true, 'preview: backup date/time shown, file fingerprint verified');
ok(['attendance', 'incomes', 'payrollEmployees', 'farm', 'meta', 'users'].every(p => pv.rows.some(r => r.part === p)), 'preview lists every collection in the backup');

// ---- 3. Unauthorised attempts ------------------------------------------------
ok(await refusedWith(call(null, { name: B.name, mode: 'restore', confirm: 'RESTORE' }), /sign in|unauthenticated/i), 'refused: not signed in');
ok(await refusedWith(call({ uid: 'e1', token: { role: 'employee', jobTitle: 'financial' } }, { name: B.name, mode: 'restore', confirm: 'RESTORE' }), /owner|permission/i), 'refused: Financial Staff');
ok(await refusedWith(call({ uid: 'c1', token: { role: 'coadmin' } }, { name: B.name, mode: 'preview' }), /owner|permission/i), 'refused: co-administrator (even a preview)');
ok(await refusedWith(call({ uid: 'owner1', token: { role: 'administrator', mfaReq: true, auth_time: N + 200, mfa: [N + 100] } }, { name: B.name, mode: 'restore', confirm: 'RESTORE' }), /authenticator|mfa/i), 'refused: owner whose sign-in was not finished with the authenticator code');
ok(await refusedWith(call(OWNER, { name: 'backups/../security/x.json.gz', mode: 'preview' }), /Unknown backup/), 'refused: a file outside the backups folder');

// Owner with an authenticator: the code is required, a wrong one is logged
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
await db.collection('security').doc('owner1').set({ totpSecret: SECRET });
function totpNow() {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const ch of SECRET) bits += alpha.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const ctr = Buffer.alloc(8); const step = Math.floor(Date.now() / 30000); ctr.writeUInt32BE(Math.floor(step / 2 ** 32), 0); ctr.writeUInt32BE(step % 2 ** 32, 4);
  const h = crypto.createHmac('sha1', key).update(ctr).digest(); const o = h[h.length - 1] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
// The same code can't be used twice (replay protection), so each attempt
// below starts from a fresh code, as a person would wait for the next one.
async function freshCode() { await db.collection('security').doc('owner1').set({ totpSecret: SECRET }); return totpNow(); }
ok((await call(OWNER, { name: B.name, mode: 'preview' })).needsCode === true, 'owner with an authenticator: preview says the code is needed');
ok(await refusedWith(call(OWNER, { name: B.name, mode: 'restore', confirm: 'RESTORE', code: '000000' }), /wrong|code/i), 'refused: wrong authenticator code');
ok((await audits()).some(a => a.action === 'backup-restore-refused'), 'refused attempt written to the audit log');
ok(await refusedWith(call(OWNER, { name: B.name, mode: 'restore', code: await freshCode() }), /RESTORE/), 'refused: RESTORE not typed');

// ---- 4. Accidental deletion and modification of large collections ------------
await db.recursiveDelete(db.collection('attendance'));
await db.recursiveDelete(db.collection('payrollEmployees'));
await db.collection('incomes').doc('in5').set({ amount: 1, cat: 'tampered' });
await db.collection('farms').doc('kenokip').set({ version: 99, flock: [] });
await db.collection('meta').doc('securitySettings').set({ deleteWho: 'everyone', mfaFor: 'owner' }); // owner has since turned on 2-step sign-in
await db.collection('incomes').doc('in-new').set({ amount: 5, cat: 'after backup' });
t = Date.now();
const R = await call(OWNER, { name: B.name, mode: 'restore', confirm: 'RESTORE', strategy: 'replace', code: await freshCode() });
const restoreSecs = (Date.now() - t) / 1000;
ok(R.status === 'complete' && R.failedParts.length === 0, 'full restore reported complete (' + R.verified.ok + '/' + R.verified.checked + ' records and sub-records read back, ' + restoreSecs.toFixed(1) + ' s)');
ok((await db.collection('attendance').count().get()).data().count === BIG, 'large collection fully restored (' + BIG + ' records)');
let subs = 0; for (let e = 0; e < EMP; e++) subs += (await db.collection('payrollEmployees').doc('pe' + e).collection('salaryHistory').count().get()).data().count;
ok(subs === EMP * HIST, 'salary history fully restored (' + subs + ' sub-records)');
ok((await db.collection('incomes').doc('in5').get()).data().amount === 105 && (await db.collection('farms').doc('kenokip').get()).data().version === 3, 'modified records put back');
ok((await db.collection('incomes').doc('in-new').get()).exists, 'record made after the backup kept');
const ss = (await db.collection('meta').doc('securitySettings').get()).data();
ok(ss.deleteWho === 'admins' && ss.mfaFor === 'owner', 'settings restored, but the live 2-step sign-in level was not changed by the old copy');
ok(R.parts.every(p => p.status === 'ok') && R.parts.length === R.rows.length, 'result lists every collection as restored');
ok((await audits()).some(a => a.action === 'backup-restored'), 'successful restore in the audit log');
const rs1 = (await db.collection('meta').doc('restoreStatus').get()).data();
ok(rs1.inProgress === false && rs1.result.status === 'complete' && rs1.progress.attendance.status === 'ok', 'restore progress and result recorded');

// ---- 5. A collection that fails to restore ----------------------------------
// A real backup file in which one collection holds a record Firestore will
// not accept (a reserved field name). The other collections must still be
// restored, the bad one reported as failed, and the restore NOT called complete.
async function storeCrafted(name, obj, opts) {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(obj)));
  const sha = crypto.createHash('sha256').update(gz).digest('hex');
  await bucket.file(name).save(gz, { resumable: false, metadata: { metadata: opts && opts.noFingerprint ? {} : { sha256: sha } } });
  if (!(opts && opts.noFingerprint)) await db.collection('backupIndex').doc(name.replace('backups/', '')).set({ name, sha256: sha });
  return gz;
}
const crafted = { kind: 'kenokip-backup', version: 3, createdAt: new Date().toISOString(), createdAtMs: Date.now(), reason: 'crafted', projectId: 'demo-kenokip',
  farm: { version: 3 }, meta: {}, collections: { duties: [{ _id: 'd1', task: 'ok' }, { _id: 'd2', __bad__: 1 }], expenses: [{ _id: 'x1', amount: 10 }] }, counts: { duties: 2, expenses: 1 }, errors: [] };
await storeCrafted('backups/2026-12-20_1_crafted-fail.json.gz', crafted);
const RF = await call(OWNER, { name: 'backups/2026-12-20_1_crafted-fail.json.gz', mode: 'restore', confirm: 'RESTORE', strategy: 'replace', code: await freshCode() });
const duties = RF.parts.find(p => p.part === 'duties'), exps = RF.parts.find(p => p.part === 'expenses');
ok(RF.status === 'incomplete' && RF.failedParts.indexOf('duties') >= 0, 'failing collection: restore reported INCOMPLETE, not success');
ok(duties.status === 'failed' && duties.failed === 1 && duties.problems.some(x => /d2/.test(x)), 'the failed collection and record are named with the reason');
ok(exps.status === 'ok' && (await db.collection('expenses').doc('x1').get()).exists, 'other collections still restored and checked');
ok((await audits()).some(a => a.action === 'backup-restore-problems' && /FAILED: duties/.test(a.detail)), 'incomplete restore in the audit log, naming the failed collection');

// A backup that was itself incomplete is never reported as a complete restore
await storeCrafted('backups/2026-12-20_2_crafted-gap.json.gz', Object.assign({}, crafted, { collections: { expenses: [{ _id: 'x1', amount: 10 }] }, counts: { expenses: 1 }, errors: [{ where: 'messages', error: 'timeout' }] }));
const RG = await call(OWNER, { name: 'backups/2026-12-20_2_crafted-gap.json.gz', mode: 'restore', confirm: 'RESTORE', code: await freshCode() });
ok(RG.status === 'incomplete' && RG.backupGaps.indexOf('messages') >= 0, 'restore from an incomplete backup reported incomplete (missing: messages)');

// ---- 6. Damaged or changed backup files are refused -------------------------
const [orig] = await bucket.file(B.name).download();
const changed = JSON.parse(zlib.gunzipSync(orig).toString()); changed.collections.incomes[0].amount = 999999;
await bucket.file(B.name).save(zlib.gzipSync(Buffer.from(JSON.stringify(changed))), { resumable: false }); // fingerprint now differs from the backup list
const pvBad = await call(OWNER, { name: B.name, mode: 'preview' });
ok(pvBad.canRestore === false && pvBad.backup.integrity.status === 'changed', 'changed file: preview shows it failed the integrity check');
const before = (await db.collection('incomes').doc('in0').get()).data().amount;
ok(await refusedWith(call(OWNER, { name: B.name, mode: 'restore', confirm: 'RESTORE', code: await freshCode() }), /refused/i), 'changed file: restore refused');
ok((await db.collection('incomes').doc('in0').get()).data().amount === before, 'changed file: nothing written');
await bucket.file(B.name).save(orig, { resumable: false });
await storeCrafted('backups/2026-12-20_3_counts.json.gz', Object.assign({}, crafted, { counts: { duties: 5, expenses: 1 } }));
ok(await refusedWith(call(OWNER, { name: 'backups/2026-12-20_3_counts.json.gz', mode: 'restore', confirm: 'RESTORE', code: await freshCode() }), /duties: 2 records in the file, 5/), 'file with missing records (counts differ): refused');
await bucket.file('backups/2026-12-20_4_junk.json.gz').save(Buffer.from('not a backup'), { resumable: false });
ok((await call(OWNER, { name: 'backups/2026-12-20_4_junk.json.gz', mode: 'preview' })).backup.integrity.status === 'unreadable', 'unreadable file: shown as unreadable, cannot be restored');

// Older backup without a fingerprint: only with an explicit acknowledgement
await storeCrafted('backups/2026-12-20_5_old.json.gz', Object.assign({}, crafted, { collections: { expenses: [{ _id: 'x2', amount: 20 }] }, counts: { expenses: 1 } }), { noFingerprint: true });
const pvOld = await call(OWNER, { name: 'backups/2026-12-20_5_old.json.gz', mode: 'preview' });
ok(pvOld.needsUncheckedOk === true && pvOld.backup.integrity.status === 'no-fingerprint', 'backup without a fingerprint: preview says it cannot be proven unchanged');
ok(await refusedWith(call(OWNER, { name: 'backups/2026-12-20_5_old.json.gz', mode: 'restore', confirm: 'RESTORE', code: await freshCode() }), /fingerprint/), 'backup without a fingerprint: refused without the owner\'s acknowledgement');
ok((await call(OWNER, { name: 'backups/2026-12-20_5_old.json.gz', mode: 'restore', confirm: 'RESTORE', code: await freshCode(), acceptUnchecked: true })).status === 'complete', 'backup without a fingerprint: restored after acknowledgement');

// Backup from another project (e.g. the real farm's file on the test copy)
await storeCrafted('backups/2026-12-20_6_other.json.gz', Object.assign({}, crafted, { projectId: 'kenokip-farm', collections: { expenses: [{ _id: 'x3', amount: 30 }] }, counts: { expenses: 1 } }));
const pvOther = await call(OWNER, { name: 'backups/2026-12-20_6_other.json.gz', mode: 'preview' });
ok(pvOther.canRestore === false && /another Firebase project/.test(pvOther.blockers.join(' ')), 'backup from another project: preview blocks it');
ok(await refusedWith(call(OWNER, { name: 'backups/2026-12-20_6_other.json.gz', mode: 'restore', confirm: 'RESTORE', code: await freshCode() }), /another Firebase project/) && !(await db.collection('expenses').doc('x3').get()).exists, 'backup from another project: refused, nothing written');

// ---- 7. One restore at a time; a cut-off restore is detected ----------------
await db.collection('meta').doc('restoreStatus').set({ inProgress: true, startedAtMs: Date.now(), untilMs: Date.now() + 600000, name: 'x' });
ok(await refusedWith(call(OWNER, { name: B.name, mode: 'restore', confirm: 'RESTORE', code: await freshCode() }), /already running/), 'second restore while one is running: refused');
await db.collection('meta').doc('restoreStatus').set({ inProgress: true, startedAtMs: Date.now() - 7200000, untilMs: Date.now() - 1000, name: 'cut-off' });
const now = Date.now();
ok((await backups.healthProblems({ weekly: false }, { restore: (await db.collection('meta').doc('restoreStatus').get()).data() }, now)).some(p => /cut off/.test(p)), 'restore that was cut off: flagged by the morning check');
const RA = await call(OWNER, { name: B.name, mode: 'restore', confirm: 'RESTORE', strategy: 'missing', code: await freshCode() });
const rs2 = (await db.collection('meta').doc('restoreStatus').get()).data();
ok(RA.status === 'complete' && rs2.interrupted && rs2.interrupted.name === 'cut-off', 'after a cut-off restore, running it again works and the interruption is recorded');

// ---- 8. Backup failure: recorded, emailed straight away, retried, flagged ---
const badApp = admin.initializeApp({ projectId: 'demo-kenokip', storageBucket: 'bad/bucket' }, 'dr-bad'); // a bucket the storage service refuses (as when the bucket is missing or permission is gone)
const badBackups = require('./farmsettings.js')(badApp, badApp.firestore(), platform);
sent.length = 0;
let threw = false;
try { await badBackups.triggers.weeklyBackup.run({}); } catch (e) { threw = true; }
const stF = (await db.collection('meta').doc('backupStatus').get()).data();
ok(threw, 'failed weekly backup ends with an error, so Cloud Scheduler retries it (retryCount 2)');
ok(stF.lastAppBackupFailure && stF.lastAppBackupFailure.reason === 'weekly' && stF.lastAppBackupFailure.problem, 'failure recorded with the reason: ' + String(stF.lastAppBackupFailure && stF.lastAppBackupFailure.problem).slice(0, 60));
ok(sent.some(m => /Backup FAILED/.test(m.subject) && m.to === 'owner@example.test'), 'administrator emailed straight away');
ok((await audits()).some(a => a.action === 'backup-failed'), 'failure in the audit log');
sent.length = 0;
await backups.triggers.backupHealthCheck.run({});
const stH = (await db.collection('meta').doc('backupStatus').get()).data();
ok(stH.lastCheck.ok === false && stH.lastCheck.problems.some(p => /failed/.test(p)) && sent.some(m => /Backup problem/.test(m.subject)), 'next morning\'s check flags the failure and emails again');
const hp = backups.healthProblems;
ok((await hp({ weekly: true }, { lastAppBackup: { atMs: now, errors: [], verified: true }, appBackupAttempt: { reason: 'weekly', startedAtMs: now - 3 * 3600000, finishedAtMs: null } }, now)).some(p => /never finished/.test(p)), 'backup that was cut off (timeout/crash): flagged');
const B2 = await backups.makeBackup('after-fix', 'owner1');
ok(B2.verified && (await hp({ weekly: true }, (await db.collection('meta').doc('backupStatus').get()).data(), Date.now())).length === 0, 'after a good backup, the failure is no longer reported');

// ---- 9. Retention never removes the good backups ----------------------------
await wipe();
await db.collection('farms').doc('kenokip').set({ version: 1 });
const names = [];
for (let i = 0; i < 12; i++) { names.push((await backups.makeBackup('ret' + String(i).padStart(2, '0'), 'owner1')).name); await new Promise(r => setTimeout(r, 5)); }
names.sort().reverse(); // newest first
for (const n of names.slice(0, 9)) await bucket.file(n).setMetadata({ metadata: { verified: 'no' } });
const removed = await backups.pruneBackups(8);
const [left] = await bucket.getFiles({ prefix: 'backups/' });
const leftNames = left.map(f => f.name);
ok(removed === 1 && leftNames.length === 11 && leftNames.indexOf(names[8]) < 0, 'keep 8: the 8 newest kept, and older ones beyond that removed');
ok(names.slice(9).every(n => leftNames.indexOf(n) >= 0), 'the newest 3 verified backups are always kept, even past the limit');
ok(!(await db.collection('backupIndex').doc(names[8].replace('backups/', '')).get()).exists, 'removed backup also removed from the backup list');
await db.collection('meta').doc('backupSettings').set({ keepCount: 1 });
ok((await backups.backupSettings()).keepCount === 8, 'retention setting is clamped (never fewer than 8)');

console.log('DR time: ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s (backup of ' + B.docs + ' records ' + backupSecs.toFixed(1) + ' s, full restore ' + restoreSecs.toFixed(1) + ' s)');
console.log(fails ? fails + ' failed' : 'All disaster-recovery checks passed.');
process.exit(fails ? 1 : 0);
