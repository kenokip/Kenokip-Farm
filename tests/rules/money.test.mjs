// Rules for the money collections + the real migration function, against the emulator.
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where } from 'firebase/firestore';
import { createRequire } from 'module';
const require = createRequire(new URL('../../functions/package.json', import.meta.url)); // firebase-admin from functions/, the version the backend uses
const env = await initializeTestEnvironment({ projectId: 'demo-kenokip',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:8181 } });
// Test tokens are signed in "now" (the library's default sign-in time is
// 1970, which the 12-hour session limit in the rules treats as expired).
{ const _ac = env.authenticatedContext.bind(env); env.authenticatedContext = (uid, t) => _ac(uid, Object.assign({ iat: Math.floor(Date.now() / 1000) }, t || {})); }
let fails = 0;
async function t(name, p){ try{ await p; console.log('PASS '+name); }catch(e){ fails++; console.log('FAIL '+name+' — '+String(e.message).slice(0,160)); } }
const ok = (c, name) => { if(c) console.log('PASS '+name); else { fails++; console.log('FAIL '+name); } };

// ---- 1. Migration with the real function (Admin SDK on the emulator)
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8181';
process.env.GCLOUD_PROJECT = 'demo-kenokip';
const admin = require('firebase-admin');
admin.initializeApp({ projectId:'demo-kenokip' });
const adb = admin.firestore();
await adb.collection('farms').doc('kenokip').set({ version:1, settings:{}, eggs:[{id:'e1',total:3}],
  incomes:[{id:'inc_a', date:'2026-11-01', category:'Egg Sales', amount:500, note:'', recordedByRole:'Farmhand'}, {id:'inc_b', date:'2026-11-02', category:'Milk Sales', amount:900}],
  expenses:[{id:'exp_a', date:'2026-11-03', category:'Feed', amount:2000}] });
const money = require('./money.js')(admin, adb);
let backups = 0;
const trigger = money.migrateTrigger({ audit: async ()=>{} }, async ()=>{ backups++; return { name:'backups/test.json.gz' }; });
// Real sign-in tokens always carry auth_time; owner sign-ins over 12 hours old are refused.
const call = (auth) => trigger.run({ auth: Object.assign({}, auth, { token: Object.assign({ auth_time: Math.floor(Date.now() / 1000) - 60 }, auth.token) }), data:{} });
await t('farmhand cannot run the move', assertFails(call({ uid:'fh1', token:{ role:'employee', jobTitle:'farmhand' } })));
const res = await call({ uid:'owner', token:{ role:'administrator' } });
const farm = (await adb.collection('farms').doc('kenokip').get()).data();
ok(backups===1, 'a backup is made before the move');
ok(res.counts.incomes===2 && res.counts.expenses===1, 'move reports 2 incomes, 1 expense');
ok(!('incomes' in farm) && !('expenses' in farm) && farm.moneySplit && farm.eggs.length===1, 'farm record keeps everything else, loses money arrays, marked moved');
const incA = (await adb.collection('incomes').doc('inc_a').get()).data();
ok(incA && incA.amount===500 && incA.recordedByUid===null, 'records copied with ids and amounts unchanged');
const again = await call({ uid:'owner', token:{ role:'administrator' } });
ok(again.already===true && backups===1, 'running it twice does nothing the second time');
// Finance mirror helper writes to the collection after the move
await adb.runTransaction(async (tx) => { const snap = await tx.get(adb.collection('farms').doc('kenokip')); money.txPutIncome(tx, snap, 'inc_fin_T1', {date:'2026-11-05', category:'M-Pesa / Bank', amount:1200, note:'Till'}); });
ok((await adb.collection('incomes').doc('inc_fin_T1').get()).exists && !('incomes' in (await adb.collection('farms').doc('kenokip').get()).data()), 'M-Pesa receipts land in the protected collection');
const withM = await money.withMoney((await adb.collection('farms').doc('kenokip').get()).data());
ok(withM.incomes.length===3 && withM.expenses.length===1, 'digest/summary loader sees all money');

// ---- 2. Rules on the moved records
const owner = env.authenticatedContext('owner', {role:'administrator'}).firestore();
const fin = env.authenticatedContext('fin1', {role:'employee', jobTitle:'financial'}).firestore();
const fh = env.authenticatedContext('fh1', {role:'employee', jobTitle:'farmhand'}).firestore();
const vet = env.authenticatedContext('vet1', {role:'employee', jobTitle:'vet'}).firestore();
await t('administrator reads all incomes', assertSucceeds(getDocs(collection(owner,'incomes'))));
await t('financial staff read all expenses', assertSucceeds(getDocs(collection(fin,'expenses'))));
await t('farmhand cannot read the farm\'s incomes', assertFails(getDoc(doc(fh,'incomes/inc_b'))));
await t('farmhand cannot list all incomes', assertFails(getDocs(collection(fh,'incomes'))));
const mine = { id:'inc_fh', date:'2026-11-06', category:'Egg Sales', amount:300, note:'Sold 15 eggs', recordedByUid:'fh1' };
await t('farmhand records an egg sale', assertSucceeds(setDoc(doc(fh,'incomes/inc_fh'), mine)));
await t('farmhand reads own sales (query)', assertSucceeds(getDocs(query(collection(fh,'incomes'), where('recordedByUid','==','fh1')))));
await t('farmhand edits own sale', assertSucceeds(updateDoc(doc(fh,'incomes/inc_fh'), {amount:320})));
await t('farmhand cannot take over someone else\'s record', assertFails(setDoc(doc(fh,'incomes/inc_b'), {id:'inc_b', date:'2026-11-02', category:'Milk Sales', amount:1, recordedByUid:'fh1'})));
await t('farmhand cannot record money as someone else', assertFails(setDoc(doc(fh,'incomes/inc_fake'), {id:'inc_fake', date:'2026-11-06', category:'Egg Sales', amount:5, recordedByUid:'owner'})));
await t('vet cannot record money', assertFails(setDoc(doc(vet,'expenses/exp_v'), {id:'exp_v', date:'2026-11-06', category:'Vaccines & Medication', amount:5, recordedByUid:'vet1'})));
await t('negative / malformed amounts refused', assertFails(setDoc(doc(owner,'expenses/exp_bad'), {id:'exp_bad', date:'2026-11-06', category:'Feed', amount:-5})));
await t('record id must match its document', assertFails(setDoc(doc(owner,'expenses/exp_x'), {id:'other', date:'2026-11-06', category:'Feed', amount:5})));
await t('farmhand soft-deletes own sale', assertSucceeds(updateDoc(doc(fh,'incomes/inc_fh'), {deletedAtMs:Date.now(), deletedByUid:'fh1'})));
await t('financial staff edit any record', assertSucceeds(updateDoc(doc(fin,'incomes/inc_b'), {note:'checked'})));
// Farm record: old app versions cannot put money back
await t('old app version cannot write incomes back into the farm record', assertFails(updateDoc(doc(owner,'farms/kenokip'), {incomes:[{id:'x'}]})));
await t('normal farm saves still work after the move', assertSucceeds(updateDoc(doc(fh,'farms/kenokip'), {eggs:[{id:'e1',total:4}]})));
await env.cleanup();
console.log(fails ? fails+' FAILED' : 'all money tests passed'); process.exit(fails?1:0);
