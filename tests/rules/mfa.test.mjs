// 2-step sign-in in the database rules: someone covered (mfaReq) gets their
// powers only in a sign-in whose time (auth_time) is on their verified list.
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { ref, getBytes, uploadBytes } from 'firebase/storage';
const env = await initializeTestEnvironment({ projectId: 'demo-kenokip-mfa',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:8181 },
  storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:9199 } });
let fails = 0;
async function t(name, p){ try{ await p; console.log('PASS '+name); }catch(e){ fails++; console.log('FAIL '+name+' — '+String(e.message).slice(0,140)); } }
await env.withSecurityRulesDisabled(async c => {
  const f = c.firestore();
  await setDoc(doc(f,'farms/kenokip'), { version:1, settings:{}, eggs:[] });
  await setDoc(doc(f,'finance/kenokip'), { balance: 1 });
  await setDoc(doc(f,'incomes/i1'), { amount: 5, recordedByUid: 'x' });
  await setDoc(doc(f,'auditLog/a1'), { action: 'x' });
  await setDoc(doc(f,'users/own1'), { role: 'administrator' });
  await uploadBytes(ref(c.storage(), 'attachments/expense/e1/p.jpg'), new Uint8Array([1,2]), { contentType: 'image/jpeg', customMetadata: { uploadedBy: 'x' } });
});
const ctx = (uid, claims) => env.authenticatedContext(uid, claims);
const T = 1765000000;
const ownerUnverified = ctx('own1', { role:'administrator', mfaReq:true, auth_time:T, mfa:[T-500] });
const ownerVerified = ctx('own1', { role:'administrator', mfaReq:true, auth_time:T, mfa:[T-500, T] });
const ownerNotCovered = ctx('own1', { role:'administrator', auth_time:T });
const finUnverified = ctx('fin1', { role:'employee', jobTitle:'financial', mfaReq:true, auth_time:T });
const finVerified = ctx('fin1', { role:'employee', jobTitle:'financial', mfaReq:true, auth_time:T, mfa:[T] });
const hand = ctx('fh1', { role:'employee', jobTitle:'farmhand', auth_time:T });

await t('password-only owner sign-in cannot read the farm record', assertFails(getDoc(doc(ownerUnverified.firestore(),'farms/kenokip'))));
await t('password-only owner sign-in cannot read the Finance ledger', assertFails(getDoc(doc(ownerUnverified.firestore(),'finance/kenokip'))));
await t('password-only owner sign-in cannot read money records', assertFails(getDoc(doc(ownerUnverified.firestore(),'incomes/i1'))));
await t('password-only owner sign-in cannot read the activity log', assertFails(getDoc(doc(ownerUnverified.firestore(),'auditLog/a1'))));
await t('password-only owner sign-in cannot change the farm', assertFails(updateDoc(doc(ownerUnverified.firestore(),'farms/kenokip'), { 'settings.x': 1 })));
await t('password-only owner sign-in cannot fetch record photos', assertFails(getBytes(ref(ownerUnverified.storage(), 'attachments/expense/e1/p.jpg'))));
await t('an older verified sign-in does not unlock a new one', assertFails(getDoc(doc(ownerUnverified.firestore(),'users/own1'))));
await t('verified owner sign-in reads the farm record', assertSucceeds(getDoc(doc(ownerVerified.firestore(),'farms/kenokip'))));
await t('verified owner sign-in reads the Finance ledger', assertSucceeds(getDoc(doc(ownerVerified.firestore(),'finance/kenokip'))));
await t('verified owner sign-in changes the farm', assertSucceeds(updateDoc(doc(ownerVerified.firestore(),'farms/kenokip'), { 'settings.x': 2 })));
await t('verified owner sign-in fetches record photos', assertSucceeds(getBytes(ref(ownerVerified.storage(), 'attachments/expense/e1/p.jpg'))));
await t('owner not covered (2-step off) works as before', assertSucceeds(getDoc(doc(ownerNotCovered.firestore(),'finance/kenokip'))));
await t('password-only Financial Staff sign-in cannot read the Finance ledger', assertFails(getDoc(doc(finUnverified.firestore(),'finance/kenokip'))));
await t('verified Financial Staff sign-in reads the Finance ledger', assertSucceeds(getDoc(doc(finVerified.firestore(),'finance/kenokip'))));
await t('farmhand (never covered) is unaffected', assertSucceeds(getDoc(doc(hand.firestore(),'farms/kenokip'))));
await t('public farm profile stays readable during sign-in', assertSucceeds(getDoc(doc(ownerUnverified.firestore(),'meta/farmProfile'))));
await env.cleanup();
console.log(fails ? fails+' failed' : 'All 2-step sign-in rule checks passed.');
process.exit(fails ? 1 : 0);
