import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, addDoc } from 'firebase/firestore';
const env = await initializeTestEnvironment({ projectId: 'demo-kenokip', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:8181 } });
// Test tokens are signed in "now" (the library's default sign-in time is
// 1970, which the 12-hour session limit in the rules treats as expired).
{ const _ac = env.authenticatedContext.bind(env); env.authenticatedContext = (uid, t) => _ac(uid, Object.assign({ iat: Math.floor(Date.now() / 1000) }, t || {})); }
let fails = 0;
async function t(name, p){ try{ await p; console.log('PASS '+name); }catch(e){ fails++; console.log('FAIL '+name+' — '+String(e.message).slice(0,140)); } }
await env.withSecurityRulesDisabled(async c => {
  const db = c.firestore();
  await setDoc(doc(db,'staffProfiles/fh1'), {department:'Poultry', leaveDays:21});
  await setDoc(doc(db,'staffProfiles/fh2'), {department:'Dairy', leaveDays:21});
  await setDoc(doc(db,'attendance/2026-12-01_fh2'), {uid:'fh2', date:'2026-12-01', status:'absent', markedBy:'sup1'});
  await setDoc(doc(db,'attendance/2026-12-02_fh1'), {uid:'fh1', date:'2026-12-02', status:'absent', markedBy:'sup1'});
  await setDoc(doc(db,'leaveRequests/l2'), {uid:'fh2', type:'sick', start:'2026-12-01', end:'2026-12-01', days:1, status:'pending', reason:'flu'});
  await setDoc(doc(db,'duties/d1'), {title:'Clean brooder', assigneeUid:'fh1', status:'open', createdBy:'sup1'});
  await setDoc(doc(db,'duties/d2'), {title:'Fix fence', assigneeUid:'fh2', status:'open', createdBy:'sup1'});
  await setDoc(doc(db,'performanceReviews/r1'), {uid:'fh1', shared:true, period:'Q4', date:'2026-12-01', ratings:{quality:4}, reviewerUid:'owner'});
  await setDoc(doc(db,'performanceReviews/r2'), {uid:'fh1', shared:false, period:'Q3', date:'2026-09-01', ratings:{quality:2}, reviewerUid:'owner'});
});
const owner = env.authenticatedContext('owner', {role:'administrator'}).firestore();
const sup = env.authenticatedContext('sup1', {role:'employee', jobTitle:'supervisor'}).firestore();
const fh = env.authenticatedContext('fh1', {role:'employee', jobTitle:'farmhand'}).firestore();
const outsider = env.authenticatedContext('x', {}).firestore();
// Profiles
await t('employee reads own HR details', assertSucceeds(getDoc(doc(fh,'staffProfiles/fh1'))));
await t('employee cannot read a colleague\'s HR details', assertFails(getDoc(doc(fh,'staffProfiles/fh2'))));
await t('employee cannot change own HR details (leave allowance)', assertFails(updateDoc(doc(fh,'staffProfiles/fh1'), {leaveDays:60})));
await t('HR details are changed only through the directory functions (history kept), not directly — even by the owner', assertFails(updateDoc(doc(owner,'staffProfiles/fh1'), {department:'Dairy'})));
await t('owner reads HR details', assertSucceeds(getDoc(doc(owner,'staffProfiles/fh1'))));
// Attendance
await t('employee checks in for today', assertSucceeds(setDoc(doc(fh,'attendance/2026-12-03_fh1'), {uid:'fh1', date:'2026-12-03', status:'present', markedBy:'fh1', checkIn:'07:02'})));
await t('employee cannot overwrite a supervisor\'s "absent"', assertFails(setDoc(doc(fh,'attendance/2026-12-02_fh1'), {uid:'fh1', date:'2026-12-02', status:'present', markedBy:'fh1'})));
await t('employee cannot mark someone else', assertFails(setDoc(doc(fh,'attendance/2026-12-03_fh2'), {uid:'fh2', date:'2026-12-03', status:'present', markedBy:'fh1'})));
await t('employee checks out of their own day', assertSucceeds(updateDoc(doc(fh,'attendance/2026-12-03_fh1'), {checkOut:'13:31', checkOutAtMs:1, workedMins:389})));
await t('employee checks out even when a supervisor marked them', assertSucceeds(updateDoc(doc(fh,'attendance/2026-12-02_fh1'), {checkOut:'17:00', checkOutAtMs:1, workedMins:0})));
await t('employee cannot change their status while checking out', assertFails(updateDoc(doc(fh,'attendance/2026-12-02_fh1'), {checkOut:'17:05', status:'present'})));
await t('employee cannot check someone else out', assertFails(updateDoc(doc(fh,'attendance/2026-12-01_fh2'), {checkOut:'17:00', checkOutAtMs:1, workedMins:0})));
await t('employee cannot mark themselves on leave', assertFails(setDoc(doc(fh,'attendance/2026-12-04_fh1'), {uid:'fh1', date:'2026-12-04', status:'leave', markedBy:'fh1'})));
await t('document id must be date_uid', assertFails(setDoc(doc(sup,'attendance/whatever'), {uid:'fh1', date:'2026-12-03', status:'present', markedBy:'sup1'})));
await t('supervisor marks anyone', assertSucceeds(setDoc(doc(sup,'attendance/2026-12-03_fh2'), {uid:'fh2', date:'2026-12-03', status:'late', markedBy:'sup1'})));
await t('employee sees only own attendance (query)', assertSucceeds(getDocs(query(collection(fh,'attendance'), where('uid','==','fh1')))));
await t('employee cannot list everyone\'s attendance', assertFails(getDocs(collection(fh,'attendance'))));
await t('supervisor lists all attendance', assertSucceeds(getDocs(collection(sup,'attendance'))));
// Leave
await t('employee requests leave', assertSucceeds(addDoc(collection(fh,'leaveRequests'), {uid:'fh1', type:'annual', start:'2026-12-20', end:'2026-12-24', days:5, status:'pending', reason:'Christmas'})));
await t('employee cannot approve their own request', assertFails(addDoc(collection(fh,'leaveRequests'), {uid:'fh1', type:'annual', start:'2026-12-27', end:'2026-12-28', days:2, status:'approved'})));
await t('employee cannot read a colleague\'s leave reason', assertFails(getDoc(doc(fh,'leaveRequests/l2'))));
await t('supervisor cannot read leave requests', assertFails(getDoc(doc(sup,'leaveRequests/l2'))));
await t('administrator approves', assertSucceeds(updateDoc(doc(owner,'leaveRequests/l2'), {status:'approved', decidedBy:'owner'})));
await t('dates the wrong way round refused', assertFails(addDoc(collection(owner,'leaveRequests'), {uid:'fh1', type:'annual', start:'2026-12-10', end:'2026-12-01', days:1, status:'approved'})));
// Duties
await t('employee sees own duties (query)', assertSucceeds(getDocs(query(collection(fh,'duties'), where('assigneeUid','==','fh1')))));
await t('employee cannot read a colleague\'s duty', assertFails(getDoc(doc(fh,'duties/d2'))));
await t('employee marks own duty done', assertSucceeds(updateDoc(doc(fh,'duties/d1'), {status:'done', doneBy:'fh1', doneAtMs:1, doneNote:'done'})));
await t('employee cannot reassign or retitle a duty', assertFails(updateDoc(doc(fh,'duties/d1'), {title:'Nothing', assigneeUid:'fh2'})));
await t('employee cannot assign duties', assertFails(addDoc(collection(fh,'duties'), {title:'x', assigneeUid:'fh2', status:'open', createdBy:'fh1'})));
await t('supervisor assigns a duty', assertSucceeds(addDoc(collection(sup,'duties'), {title:'Vaccinate chicks', assigneeUid:'fh1', status:'open', createdBy:'sup1'})));
// Reviews
await t('employee reads a review shared with them', assertSucceeds(getDoc(doc(fh,'performanceReviews/r1'))));
await t('employee cannot read a private review', assertFails(getDoc(doc(fh,'performanceReviews/r2'))));
await t('employee query for shared reviews works', assertSucceeds(getDocs(query(collection(fh,'performanceReviews'), where('uid','==','fh1'), where('shared','==',true)))));
await t('employee acknowledges and comments', assertSucceeds(updateDoc(doc(fh,'performanceReviews/r1'), {acknowledgedAtMs:1, employeeComment:'Thanks'})));
await t('employee cannot change their ratings', assertFails(updateDoc(doc(fh,'performanceReviews/r1'), {ratings:{quality:5}})));
await t('supervisor cannot read reviews', assertFails(getDoc(doc(sup,'performanceReviews/r1'))));
await t('signed-in outsider gets nothing', assertFails(getDocs(collection(outsider,'duties'))));
await env.cleanup();
console.log(fails ? fails+' FAILED' : 'all HR rules tests passed'); process.exit(fails?1:0);
