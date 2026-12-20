// Restoration drill: back up a realistic farm, simulate a disaster
// (records deleted and damaged), then restore with the real restore code
// and check every record against the backup. Runs against the Firestore
// and Storage emulators only — never a real project.
import { createRequire } from 'module';
const require = createRequire(new URL('../../functions/package.json', import.meta.url));
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8181';
process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199';
process.env.GCLOUD_PROJECT = 'demo-kenokip';
const admin = require('firebase-admin');
admin.initializeApp({ projectId: 'demo-kenokip', storageBucket: 'demo-kenokip.appspot.com' }, 'restore-test');
const app = admin.app('restore-test');
const db = app.firestore();
let fails = 0;
const ok = (c, name) => { if (c) console.log('PASS ' + name); else { fails++; console.log('FAIL ' + name); } };
const t0 = Date.now();

// ---- A realistic (made-up) farm --------------------------------------------
const TS = admin.firestore.Timestamp.fromMillis(1765000000000);
const farm = { version: 7, settings: { eggPrice: 15, currencies: { KES: { rate: 1 } } },
  eggs: Array.from({ length: 30 }, (_, i) => ({ id: 'egg' + i, date: '2026-11-' + String(i % 28 + 1).padStart(2, '0'), total: 100 + i })),
  flock: [{ id: 'f1', name: 'Layers A', count: 500 }], livestock: { cattle: { herd: [{ id: 'c1', tag: 'K-01' }] } } };
await db.collection('farms').doc('kenokip').set(farm);
await db.collection('finance').doc('kenokip').set({ balance: 98000, entries: [{ id: 'fe1', amount: 98000 }], updatedAt: TS });
await db.collection('meta').doc('securitySettings').set({ deleteWho: 'supervisors' });
for (let i = 0; i < 60; i++) await db.collection('incomes').doc('drill_in' + i).set({ amount: 1000 + i, cat: 'Eggs', createdAt: TS, by: 'u1' });
for (let i = 0; i < 25; i++) await db.collection('expenses').doc('drill_ex' + i).set({ amount: 500 + i, cat: 'Feed', by: 'u2' });
await db.collection('staffProfiles').doc('drill_u1').set({ jobTitle: 'farmhand', startDate: '2025-01-10' });
await db.collection('staffPrivate').doc('drill_u1').set({ emergencyName: 'Made Up Relative', emergencyPhone: '+254 700 000 009' });
await db.collection('staffHistory').doc('drill_h1').set({ uid: 'drill_u1', kind: 'department', label: 'Department', confidential: false, atMs: 1 });
await db.collection('meta').doc('departments').set({ list: [{ id: 'poultry', name: 'Poultry Operations', active: true }] });
await db.collection('payrollEmployees').doc('drill_pe1').set({ uid: 'drill_u1', name: 'Test Worker', basic: 15000 });
for (let i = 0; i < 3; i++) await db.collection('payrollEmployees').doc('drill_pe1').collection('salaryHistory').doc('h' + i).set({ month: '2026-0' + (i + 1), amount: 15000 });
await db.collection('users').doc('drill_u1').set({ role: 'employee', jobTitle: 'farmhand', name: 'Test Worker' });
await db.collection('auditLog').doc('drill_a1').set({ action: 'egg', detail: 'original', atMs: 1 });

const audits = [];
const platform = { audit: async (a, action, detail) => { audits.push(action + ' ' + detail); }, mailer: {}, mailCreds: () => ({}), MAIL_SECRETS: [], requireOwner: (r) => r.auth };
const backups = require('./farmsettings.js')(app, db, platform);
const restore = require('./restore.js')(app, db, platform, backups);

// ---- 1. Backup, checked by reading it back ----------------------------------
const B = await backups.makeBackup('drill', 'owner');
ok(B.errors.length === 0 && B.verified === true, 'backup made and verified by reading it back (' + B.docs + ' records)');
const st = (await db.collection('meta').doc('backupStatus').get()).data();
ok(st && st.lastAppBackup && st.lastAppBackup.verified === true && st.lastAppBackup.name === B.name, 'backup status records the verified backup');

// ---- 2. Disaster -------------------------------------------------------------
const bw = db.bulkWriter();
for (let i = 0; i < 60; i++) bw.delete(db.collection('incomes').doc('drill_in' + i));
await bw.close();
await db.collection('staffProfiles').doc('drill_u1').delete();
await db.collection('staffPrivate').doc('drill_u1').delete();
await db.collection('staffHistory').doc('drill_h1').delete();
await db.collection('meta').doc('departments').delete();
await db.collection('payrollEmployees').doc('drill_pe1').collection('salaryHistory').doc('h1').delete();
await db.collection('users').doc('drill_u1').delete();
await db.collection('farms').doc('kenokip').set({ version: 8, settings: { eggPrice: 1 }, eggs: [] });
await db.collection('expenses').doc('drill_ex3').set({ amount: 1, cat: 'Wrong' });
await db.collection('finance').doc('kenokip').delete();
await db.collection('incomes').doc('drill_after').set({ amount: 5, note: 'made after the backup' });
await db.collection('auditLog').doc('drill_a1').set({ action: 'egg', detail: 'changed later', atMs: 2 });

// ---- 3. Preview writes nothing ---------------------------------------------
const pv = await restore.restoreFromBackup(B.name, { preview: true, strategy: 'replace' });
const row = (r, p) => r.rows.find(x => x.part === p) || {};
ok(row(pv, 'incomes').create >= 60 && row(pv, 'farm').differ === 1 && row(pv, 'expenses').differ === 1, 'preview counts what would be created and overwritten');
ok(row(pv, 'incomes').onlyNow >= 1, 'preview shows records that exist now but not in the backup (left alone)');
ok(!(await db.collection('incomes').doc('drill_in0').get()).exists, 'preview changed nothing');

// ---- 4. Confirmation is required ------------------------------------------
let refused = false;
try { await restore.triggers.restoreBackup.run({ auth: { uid: 'owner', token: { role: 'administrator', auth_time: Math.floor(Date.now() / 1000) - 60 } }, data: { name: B.name, mode: 'restore' } }); } catch (e) { refused = /RESTORE/.test(e.message); }
ok(refused, 'restore refused without typing RESTORE');

// ---- 5. Top-up restore: only missing records come back ---------------------
const r1 = await restore.restoreFromBackup(B.name, { strategy: 'missing', byUid: 'owner' });
ok((await db.collection('incomes').doc('drill_in59').get()).exists && (await db.collection('finance').doc('kenokip').get()).exists, 'top-up brings back deleted records');
ok((await db.collection('farms').doc('kenokip').get()).data().version === 8, 'top-up leaves existing records as they are');
ok(r1.verified.ok === r1.verified.checked, 'top-up verified: ' + r1.verified.ok + '/' + r1.verified.checked);

// ---- 6. Full restore: everything back as in the backup ---------------------
const r2 = await restore.restoreFromBackup(B.name, { strategy: 'replace', byUid: 'owner' });
const f = (await db.collection('farms').doc('kenokip').get()).data();
ok(f.version === 7 && f.eggs.length === 30 && f.livestock.cattle.herd[0].tag === 'K-01', 'farm record restored exactly');
ok((await db.collection('expenses').doc('drill_ex3').get()).data().amount === 503, 'damaged record put back');
ok((await db.collection('staffProfiles').doc('drill_u1').get()).exists, 'HR details restored');
ok((await db.collection('staffPrivate').doc('drill_u1').get()).data().emergencyName === 'Made Up Relative', 'emergency contact restored');
ok((await db.collection('staffHistory').doc('drill_h1').get()).exists, 'profile history restored');
ok(((await db.collection('meta').doc('departments').get()).data() || {}).list[0].name === 'Poultry Operations', 'departments restored');
ok((await db.collection('payrollEmployees').doc('drill_pe1').collection('salaryHistory').get()).size === 3, 'payroll salary history restored');
ok((await db.collection('users').doc('drill_u1').get()).exists, 'team list entry restored (top-up)');
ok((await db.collection('auditLog').doc('drill_a1').get()).data().detail === 'changed later', 'activity log is never overwritten');
ok((await db.collection('incomes').doc('drill_after').get()).exists, 'records made after the backup are not deleted');
const fin = (await db.collection('finance').doc('kenokip').get()).data();
ok(fin.balance === 98000 && fin.updatedAt instanceof admin.firestore.Timestamp, 'Finance ledger restored, dates restored as real timestamps');
ok((await db.collection('meta').doc('securitySettings').get()).data().deleteWho === 'supervisors', 'settings (meta) restored');
ok(r2.failed === 0 && r2.verified.ok === r2.verified.checked, 'full restore verified: ' + r2.verified.ok + '/' + r2.verified.checked + ' records read back and matched');
ok(/before-restore/.test(r2.safetyBackup), 'a safety backup was made before writing (' + r2.safetyBackup.split('/')[1] + ')');
const rs = (await db.collection('meta').doc('restoreStatus').get()).data();
ok(rs && rs.inProgress === false, 'restore marked finished');

// ---- 7. Backup monitoring --------------------------------------------------
const now = Date.now(), day = 86400000;
const hp = backups.healthProblems;
ok((await hp({ weekly: true, dailyExport: false }, { lastAppBackup: { atMs: now - day, errors: [], verified: true } }, now)).length === 0, 'monitor: recent verified backup is fine');
ok((await hp({ weekly: true }, { lastAppBackup: { atMs: now - 9 * day, errors: [], verified: true } }, now)).length === 1, 'monitor: backup older than 8 days is flagged');
ok((await hp({ weekly: true }, { lastAppBackup: { atMs: now, errors: [], verified: false, verifyProblem: 'x' } }, now)).length === 1, 'monitor: unverified backup is flagged');
ok((await hp({ weekly: false, dailyExport: true }, { lastExport: { state: 'failed', startedAtMs: now } }, now)).length === 1, 'monitor: failed daily export is flagged');
ok((await hp({ weekly: false, dailyExport: true }, { lastExport: { state: 'ok', startedAtMs: now - 31 * 3600000 } }, now)).length === 1, 'monitor: no export for 30 hours is flagged');

console.log('Drill time: ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s; backup ' + B.docs + ' records; restored ' + r2.verified.checked + ' checked.');
console.log(fails ? fails + ' failed' : 'All restore checks passed.');
process.exit(fails ? 1 : 0);
