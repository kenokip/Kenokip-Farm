// Rules for the automated-report collections, against the emulator:
// settings, scheduler health and delivery history are readable by the
// owner and co-administrator only; nobody can write them from the app
// (only Cloud Functions, with the Admin SDK, can).
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs } from 'firebase/firestore';
const env = await initializeTestEnvironment({ projectId: 'demo-kenokip',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:8181 } });
{ const _ac = env.authenticatedContext.bind(env); env.authenticatedContext = (uid, t) => _ac(uid, Object.assign({ iat: Math.floor(Date.now() / 1000) }, t || {})); }
let fails = 0;
async function t(name, p){ try{ await p; console.log('PASS '+name); }catch(e){ fails++; console.log('FAIL '+name+' — '+String(e.message).slice(0,160)); } }
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, 'meta/reportSettings'), { identity:{ senderEmail:'info@kenokipfarm.co.ke' }, daily:{ recipient:'enock@kenokipfarm.co.ke' } });
  await setDoc(doc(db, 'meta/reportStatus'), { lastRunAtMs: 1 });
  await setDoc(doc(db, 'reportDeliveries/daily_2026-12-22_owner'), { report:'daily', status:'accepted', to:'en***@kenokipfarm.co.ke', atMs:1 });
  await setDoc(doc(db, 'reportRuns/daily_2026-12-22'), { complete:true });
  await setDoc(doc(db, 'users/owner'), { role:'administrator' }); await setDoc(doc(db, 'users/co'), { role:'coadmin' });
  await setDoc(doc(db, 'users/sup'), { role:'employee', jobTitle:'supervisor' }); await setDoc(doc(db, 'users/fin'), { role:'employee', jobTitle:'financial' });
});
const mfa = { firebase:{ sign_in_second_factor:'totp' } };
const owner = env.authenticatedContext('owner', Object.assign({ role:'administrator' }, mfa)).firestore();
const co = env.authenticatedContext('co', Object.assign({ role:'coadmin' }, mfa)).firestore();
const sup = env.authenticatedContext('sup', Object.assign({ role:'employee', jobTitle:'supervisor' }, mfa)).firestore();
const fin = env.authenticatedContext('fin', Object.assign({ role:'employee', jobTitle:'financial' }, mfa)).firestore();
const anon = env.unauthenticatedContext().firestore();
await t('owner reads report settings', assertSucceeds(getDoc(doc(owner, 'meta/reportSettings'))));
await t('co-admin reads report settings', assertSucceeds(getDoc(doc(co, 'meta/reportSettings'))));
await t('owner reads delivery history', assertSucceeds(getDocs(collection(owner, 'reportDeliveries'))));
await t('owner reads scheduler status', assertSucceeds(getDoc(doc(owner, 'meta/reportStatus'))));
for (const [who, db] of [['supervisor', sup], ['financial staff', fin], ['signed-out visitor', anon]]) {
  await t(who+' cannot read report settings', assertFails(getDoc(doc(db, 'meta/reportSettings'))));
  await t(who+' cannot read delivery history', assertFails(getDocs(collection(db, 'reportDeliveries'))));
  await t(who+' cannot read scheduler status', assertFails(getDoc(doc(db, 'meta/reportStatus'))));
}
await t('owner cannot change the sender identity directly (only through the server)', assertFails(setDoc(doc(owner, 'meta/reportSettings'), { identity:{ senderEmail:'x@evil.example' } })));
await t('owner cannot fake a delivery record', assertFails(setDoc(doc(owner, 'reportDeliveries/fake'), { status:'accepted' })));
await t('owner cannot delete delivery history', assertFails(deleteDoc(doc(owner, 'reportDeliveries/daily_2026-12-22_owner'))));
await t('co-admin cannot write scheduler status', assertFails(setDoc(doc(co, 'meta/reportStatus'), { lastRunAtMs: 2 })));
await t('nobody reads or writes the run markers from the app', assertFails(getDoc(doc(owner, 'reportRuns/daily_2026-12-22'))));
await t('run markers cannot be reset from the app', assertFails(deleteDoc(doc(owner, 'reportRuns/daily_2026-12-22'))));
await env.cleanup();
console.log(fails ? fails+' failed' : 'all report rules checks passed');
process.exit(fails ? 1 : 0);
