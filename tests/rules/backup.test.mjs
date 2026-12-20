// The backup copies every collection (except the deliberate skips), pages
// through large collections, keeps payroll salary history, leaves secrets
// out, and reports what it copied. Runs the real makeBackup against the
// Firestore and Storage emulators.
import { createRequire } from 'module';
import { readFileSync } from 'fs';
import zlib from 'zlib';
const require = createRequire(new URL('../../functions/package.json', import.meta.url)); // firebase-admin from functions/, the version the backend uses
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8181';
process.env.FIREBASE_STORAGE_EMULATOR_HOST = '127.0.0.1:9199';
process.env.GCLOUD_PROJECT = 'demo-kenokip';
const admin = require('firebase-admin');
admin.initializeApp({ projectId: 'demo-kenokip', storageBucket: 'demo-kenokip.appspot.com' }, 'backup-test');
const app = admin.app('backup-test');
const db = app.firestore();
let fails = 0;
const ok = (c, name) => { if (c) console.log('PASS ' + name); else { fails++; console.log('FAIL ' + name); } };

// One document in every top-level collection the security rules know about.
const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const ruleCols = [...new Set([...rules.matchAll(/match \/([A-Za-z]+)\/\{?[A-Za-z]+\}? \{/g)].map(m => m[1]))].filter(c => c !== 'databases');
const extra = ['rateLimits', 'installOrders', 'pendingOrderPayments'];   // written only by functions
for (const c of ruleCols.concat(extra)) await db.collection(c).doc('t_' + c).set({ seeded: true });
await db.collection('farms').doc('kenokip').set({ version: 1, settings: {}, eggs: [{ id: 'e1', total: 3 }] });
await db.collection('finance').doc('kenokip').set({ balance: 4200, entries: [{ id: 'f1', amount: 4200 }] });
await db.collection('security').doc('financePortal').set({ passwordHash: 'SECRET-HASH' });
await db.collection('privateProfiles').doc('u1').set({ dob: '1990-01-01' });
await db.collection('payrollEmployees').doc('pe1').set({ uid: 'u1', name: 'A' });
await db.collection('payrollEmployees').doc('pe1').collection('salaryHistory').doc('h1').set({ amount: 15000 });
let batch = db.batch();
for (let i = 0; i < 1203; i++) { batch.set(db.collection('incomes').doc('inc_' + String(i).padStart(5, '0')), { id: 'inc_' + i, amount: i }); if (i % 400 === 399) { await batch.commit(); batch = db.batch(); } }
await batch.commit();

const audits = [];
const platform = { audit: async (a, action, detail) => { audits.push(action + ' ' + detail); }, mailer: {}, mailCreds: () => ({}), MAIL_SECRETS: [], requireOwner: () => ({ uid: 'owner' }) };
const fs = require('./farmsettings.js')(app, db, platform);
const r = await fs.makeBackup('test', 'owner');
ok(r.errors.length === 0, 'backup reports no errors');
const [buf] = await app.storage().bucket().file(r.name).download();
const b = JSON.parse(zlib.gunzipSync(buf).toString('utf8'));
const [md] = await app.storage().bucket().file(r.name).getMetadata();

ok(b.farm && b.farm.eggs.length === 1, 'farm record included');
ok(b.finance && b.finance.balance === 4200, 'Finance ledger (finance/kenokip) included');
const nInc = (await db.collection('incomes').get()).size;
ok(nInc > 1200 && b.collections.incomes.length === nInc && b.counts.incomes === nInc, 'large collection copied in full (' + nInc + ' records, in pages of 500)');
const pe = b.collections.payrollEmployees.find(x => x._id === 'pe1');
ok(pe && pe._salaryHistory && pe._salaryHistory[0].amount === 15000, 'payroll salary history kept');
ok(!b.collections.security && !JSON.stringify(b).includes('SECRET-HASH'), 'passwords and PIN hashes left out');
ok(!b.collections.privateProfiles && !JSON.stringify(b).includes('1990-01-01'), 'dates of birth left out');
const missing = ruleCols.concat(extra).filter(c => !(c in b.collections) && !(c in fs.BACKUP_SKIP) && !['farms', 'meta', 'finance'].includes(c));
ok(missing.length === 0, 'every collection is either backed up or deliberately skipped' + (missing.length ? ' — missing: ' + missing.join(', ') : ''));
for (const c of ['staffProfiles', 'staffPrivate', 'staffConfidential', 'staffHistory', 'attendance', 'leaveRequests', 'duties', 'performanceReviews', 'users', 'auditLog', 'messages'])
  ok(Array.isArray(b.collections[c]) && b.collections[c].length >= 1, c + ' included');
ok(md.metadata && md.metadata.version === '3' && Number(md.metadata.docs) === r.docs && md.metadata.errors === '0', 'file details record version, record count and errors');
ok(audits.length === 0, 'a complete backup writes no warning');

console.log(fails ? fails + ' failed' : 'All backup checks passed.');
process.exit(fails ? 1 : 0);
