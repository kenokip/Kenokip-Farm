import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { ref, uploadBytes, getBytes } from 'firebase/storage';
const env = await initializeTestEnvironment({ projectId: 'demo-kenokip',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:8181 },
  storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:9199 } });
// Test tokens are signed in "now" (the library's default sign-in time is
// 1970, which the 12-hour session limit in the rules treats as expired).
{ const _ac = env.authenticatedContext.bind(env); env.authenticatedContext = (uid, t) => _ac(uid, Object.assign({ iat: Math.floor(Date.now() / 1000) }, t || {})); }
const farm = { settings:{about:{bio:'x'}}, eggs:[], healthRecords:[], expenses:[], incomes:[], version:1 };
await env.withSecurityRulesDisabled(async c => {
  const db = c.firestore();
  await setDoc(doc(db,'farms/kenokip'), farm);
  await setDoc(doc(db,'users/u1'), {email:'a@b.c', role:'employee'});
  await setDoc(doc(db,'messages/m1'), {toUid:'all', fromUid:'admin1', body:'hi', readBy:[]});
  await uploadBytes(ref(c.storage(), 'attachments/health/h1/p.jpg'), new Uint8Array([1,2,3]), {contentType:'image/jpeg'});
});
const outsider = env.authenticatedContext('stranger', {email:'x@y.z'});      // signed in, no team role
const farmhand = env.authenticatedContext('fh1', {role:'employee', jobTitle:'farmhand'});
const vet = env.authenticatedContext('vet1', {role:'employee', jobTitle:'vet'});
const admin = env.authenticatedContext('admin1', {role:'administrator'});
let fails = 0;
async function t(name, p){ try{ await p; console.log('PASS '+name); }catch(e){ fails++; console.log('FAIL '+name+' — '+e.message.slice(0,120)); } }
const o = outsider.firestore(), f = farmhand.firestore(), v = vet.firestore(), a = admin.firestore();
await t('outsider cannot read farm records', assertFails(getDoc(doc(o,'farms/kenokip'))));
await t('outsider cannot change farm settings', assertFails(updateDoc(doc(o,'farms/kenokip'), {'settings.about.bio':'hacked'})));
await t('outsider cannot read team list', assertFails(getDoc(doc(o,'users/u1'))));
await t('outsider cannot read team-wide messages', assertFails(getDoc(doc(o,'messages/m1'))));
await t('outsider cannot read record photos', assertFails(getBytes(ref(outsider.storage(),'attachments/health/h1/p.jpg'))));
await t('outsider cannot upload record photos', assertFails(uploadBytes(ref(outsider.storage(),'attachments/health/h1/q.jpg'), new Uint8Array([1]), {contentType:'image/jpeg'})));
await t('farmhand can read farm records', assertSucceeds(getDoc(doc(f,'farms/kenokip'))));
await t('farmhand can log eggs', assertSucceeds(updateDoc(doc(f,'farms/kenokip'), {eggs:[{id:'e1',total:5}]})));
await t('farmhand cannot change health records', assertFails(updateDoc(doc(f,'farms/kenokip'), {healthRecords:[{id:'h9'}]})));
await t('farmhand can add inventory', assertSucceeds(updateDoc(doc(f,'farms/kenokip'), {inventory:[{id:'i1',name:'Drinker'}]})));
await t('vet can add health records', assertSucceeds(updateDoc(doc(v,'farms/kenokip'), {healthRecords:[{id:'h2'}]})));
await t('vet cannot change expenses', assertFails(updateDoc(doc(v,'farms/kenokip'), {expenses:[{id:'x'}]})));
await t('farmhand can read team list', assertSucceeds(getDoc(doc(f,'users/u1'))));
await t('farmhand can read team-wide messages', assertSucceeds(getDoc(doc(f,'messages/m1'))));
await t('farmhand cannot fetch health-record photos (not a health role)', assertFails(getBytes(ref(farmhand.storage(),'attachments/health/h1/p.jpg'))));
await t('vet can view health-record photos', assertSucceeds(getBytes(ref(vet.storage(),'attachments/health/h1/p.jpg'))));
await t('admin can change settings', assertSucceeds(updateDoc(doc(a,'farms/kenokip'), {'settings.about.bio':'new'})));
await t('farmhand cannot read finance ledger', assertFails(getDoc(doc(f,'finance/kenokip'))));
await t('nobody writes payslips directly', assertFails(setDoc(doc(a,'payslips/p1'), {uid:'fh1'})));
await env.cleanup();
console.log(fails ? fails+' FAILED' : 'all rules tests passed'); process.exit(fails?1:0);
