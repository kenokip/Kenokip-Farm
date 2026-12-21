// 2-step sign-in in the database rules: someone covered (mfaReq) gets their
// powers only in a sign-in whose time (auth_time) is on their verified list.
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { doc, getDoc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { ref, getBytes, uploadBytes, getMetadata } from 'firebase/storage';
const env = await initializeTestEnvironment({ projectId: 'demo-kenokip-mfa',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:8181 },
  storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:9199 } });
// Test tokens are signed in "now" (the library's default sign-in time is
// 1970, which the 12-hour session limit in the rules treats as expired).
{ const _ac = env.authenticatedContext.bind(env); env.authenticatedContext = (uid, t) => _ac(uid, Object.assign({ iat: Math.floor(Date.now() / 1000) }, t || {})); }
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
const T = Math.floor(Date.now() / 1000) - 60; // signed in a minute ago (sessions of covered roles last 12 hours)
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

// 12-hour session limit for owner, co-administrators and Financial Staff.
const H = 3600, NOW = Math.floor(Date.now() / 1000);
const ownerOld = ctx('own1', { role:'administrator', iat: NOW, auth_time: NOW - 13*H });
const ownerDay = ctx('own1', { role:'administrator', iat: NOW, auth_time: NOW - 11*H });
const coOld = ctx('co1', { role:'coadmin', iat: NOW, auth_time: NOW - 13*H });
const finOld = ctx('fin1', { role:'employee', jobTitle:'financial', iat: NOW, auth_time: NOW - 13*H });
const handOld = ctx('fh1', { role:'employee', jobTitle:'farmhand', iat: NOW, auth_time: NOW - 72*H });
await t('owner signed in 13 hours ago cannot read the Finance ledger', assertFails(getDoc(doc(ownerOld.firestore(),'finance/kenokip'))));
await t('owner signed in 13 hours ago cannot change the farm', assertFails(updateDoc(doc(ownerOld.firestore(),'farms/kenokip'), { 'settings.x': 3 })));
await t('owner signed in 13 hours ago cannot fetch record photos', assertFails(getBytes(ref(ownerOld.storage(), 'attachments/expense/e1/p.jpg'))));
// Storage's rules engine can read token numbers as decimals. The checks must
// work either way (seen live: a verified owner was refused every photo check).
{ const Tf = T + 0.5;
  const ownerDec = ctx('own1', { role:'administrator', mfaReq:true, auth_time:Tf, mfa:[Tf] });
  const ownerDecPlain = ctx('own1', { role:'administrator', auth_time:Tf });
  const ownerDecUnverified = ctx('own1', { role:'administrator', mfaReq:true, auth_time:Tf, mfa:[T-500] });
  await t('verified owner fetches photos when token numbers are decimals', assertSucceeds(getBytes(ref(ownerDec.storage(), 'attachments/expense/e1/p.jpg'))));
  await t('owner without 2-step fetches photos when token numbers are decimals', assertSucceeds(getBytes(ref(ownerDecPlain.storage(), 'attachments/expense/e1/p.jpg'))));
  await t('unverified owner still refused when token numbers are decimals', assertFails(getBytes(ref(ownerDecUnverified.storage(), 'attachments/expense/e1/p.jpg'))));
  await t('the connection check path is allowed for a verified owner (not found, not refused)',
    getMetadata(ref(ownerDec.storage(), 'attachments/expense/connection-check/none.jpg')).then(() => { throw new Error('exists?'); }, e => { if (e.code !== 'storage/object-not-found') throw e; }));
}
await t('owner signed in 11 hours ago still works', assertSucceeds(getDoc(doc(ownerDay.firestore(),'finance/kenokip'))));
await t('co-administrator signed in 13 hours ago cannot read the farm', assertFails(getDoc(doc(coOld.firestore(),'farms/kenokip'))));
await t('Financial Staff signed in 13 hours ago cannot read money records', assertFails(getDoc(doc(finOld.firestore(),'incomes/i1'))));
await t('farmhand signed in 3 days ago is unaffected (no session limit)', assertSucceeds(getDoc(doc(handOld.firestore(),'farms/kenokip'))));

// Account security events: administrators read, nobody writes from the app.
await env.withSecurityRulesDisabled(async (c) => {
  await setDoc(doc(c.firestore(),'accountEvents/e1'), { kind: 'new-device', atMs: 1 });
  await setDoc(doc(c.firestore(),'signInFailures/f1'), { count: 3 });
});
const ownerNow = ctx('own1', { role:'administrator', auth_time: NOW - 60 });
const coNow = ctx('co1', { role:'coadmin', auth_time: NOW - 60 });
await t('owner reads account security events', assertSucceeds(getDoc(doc(ownerNow.firestore(),'accountEvents/e1'))));
await t('co-administrator reads account security events', assertSucceeds(getDoc(doc(coNow.firestore(),'accountEvents/e1'))));
await t('Financial Staff cannot read account security events', assertFails(getDoc(doc(finVerified.firestore(),'accountEvents/e1'))));
await t('farmhand cannot read account security events', assertFails(getDoc(doc(hand.firestore(),'accountEvents/e1'))));
await t('owner cannot write or fake an account security event', assertFails(setDoc(doc(ownerNow.firestore(),'accountEvents/e2'), { kind: 'new-device' })));
await t('owner cannot delete an account security event', assertFails(deleteDoc(doc(ownerNow.firestore(),'accountEvents/e1'))));
await t('nobody reads the wrong-password counters', assertFails(getDoc(doc(ownerNow.firestore(),'signInFailures/f1'))));
await t('nobody writes the wrong-password counters', assertFails(setDoc(doc(hand.firestore(),'signInFailures/f2'), { count: 0 })));

await env.cleanup();
console.log(fails ? fails+' failed' : 'All 2-step sign-in rule checks passed.');
process.exit(fails ? 1 : 0);
