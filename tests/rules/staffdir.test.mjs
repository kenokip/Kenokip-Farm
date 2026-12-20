// Employee directory privacy (firestore.rules): who can read each part of an
// employee's record. Made-up people; emulator only.
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { doc, getDoc, setDoc, updateDoc, collection, getDocs, query, where } from 'firebase/firestore';
const env = await initializeTestEnvironment({ projectId: 'demo-kenokip', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:8181 } });
{ const _ac = env.authenticatedContext.bind(env); env.authenticatedContext = (uid, t) => _ac(uid, Object.assign({ iat: Math.floor(Date.now() / 1000) }, t || {})); }
let fails = 0;
async function t(name, p){ try{ await p; console.log('PASS '+name); }catch(e){ fails++; console.log('FAIL '+name+' — '+String(e.message).slice(0,140)); } }
await env.withSecurityRulesDisabled(async c => {
  const db = c.firestore();
  await setDoc(doc(db,'users/fh1'), {name:'Drill Hand', role:'employee', jobTitle:'farmhand', employeeNo:'KF-EMP-010', department:'poultry-operations', workPhone:'+254 700 000 001', supervisorUid:'sup1'});
  await setDoc(doc(db,'users/fh2'), {name:'Drill Hand Two', role:'employee', jobTitle:'farmhand', department:'dairy-operations'});
  await setDoc(doc(db,'staffProfiles/fh1'), {employmentStatus:'active', startDate:'2025-01-10', leaveDays:21, leadUids:['sup1']});
  await setDoc(doc(db,'staffProfiles/fh2'), {employmentStatus:'probation', leaveDays:21, leadUids:['head2']});
  await setDoc(doc(db,'staffPrivate/fh1'), {emergencyName:'Made Up Person', emergencyPhone:'+254 711 000 000', emergencyRelation:'Sister'});
  await setDoc(doc(db,'staffConfidential/fh1'), {notes:'Made-up HR note'});
  await setDoc(doc(db,'staffHistory/h1'), {uid:'fh1', kind:'department', label:'Department', confidential:false, atMs:1});
  await setDoc(doc(db,'staffHistory/h2'), {uid:'fh1', kind:'notes', label:'HR notes updated', confidential:true, atMs:2});
  await setDoc(doc(db,'staffHistory/h3'), {uid:'fh2', kind:'status', label:'Employment status', confidential:false, atMs:3});
  await setDoc(doc(db,'meta/departments'), {list:[{id:'poultry-operations', name:'Poultry Operations', active:true}]});
  await setDoc(doc(db,'payrollEmployees/p1'), {uid:'fh1', name:'Drill Hand', rate:20000});
  await setDoc(doc(db,'staffBadges/fh1'), {uid:'fh1', staffNo:'KF-EMP-010', token:'made-up-token-not-real-000', active:true, issuedAtMs:1});
});
const owner = env.authenticatedContext('owner', {role:'administrator'}).firestore();
const co = env.authenticatedContext('co', {role:'coadmin'}).firestore();
const sup = env.authenticatedContext('sup1', {role:'employee', jobTitle:'supervisor'}).firestore();
const head2 = env.authenticatedContext('head2', {role:'employee', jobTitle:'vet'}).firestore();
const fh = env.authenticatedContext('fh1', {role:'employee', jobTitle:'farmhand'}).firestore();
const fh2 = env.authenticatedContext('fh2', {role:'employee', jobTitle:'farmhand'}).firestore();
const fin = env.authenticatedContext('fin', {role:'employee', jobTitle:'financial'}).firestore();
const visitor = env.unauthenticatedContext().firestore();

// Directory card (work contact) — the team, not visitors.
await t('employee sees a colleague\'s directory card (work phone, department)', assertSucceeds(getDoc(doc(fh2,'users/fh1'))));
await t('visitor (not signed in) cannot see the directory', assertFails(getDoc(doc(visitor,'users/fh1'))));
await t('nobody writes directory cards directly', assertFails(updateDoc(doc(owner,'users/fh1'), {department:'x'})));
await t('team reads departments', assertSucceeds(getDoc(doc(fh,'meta/departments'))));
await t('nobody writes departments directly', assertFails(setDoc(doc(owner,'meta/departments'), {list:[]})));

// Employment record.
await t('employee reads own employment record', assertSucceeds(getDoc(doc(fh,'staffProfiles/fh1'))));
await t('supervisor reads the record of someone they supervise', assertSucceeds(getDoc(doc(sup,'staffProfiles/fh1'))));
await t('department head reads the record of their department', assertSucceeds(getDoc(doc(head2,'staffProfiles/fh2'))));
await t('supervisor cannot read the record of someone they don\'t lead', assertFails(getDoc(doc(sup,'staffProfiles/fh2'))));
await t('supervisor lists only the people they lead', assertSucceeds(getDocs(query(collection(sup,'staffProfiles'), where('leadUids','array-contains','sup1')))));
await t('supervisor cannot list every employment record', assertFails(getDocs(collection(sup,'staffProfiles'))));
await t('employee cannot read a colleague\'s employment record', assertFails(getDoc(doc(fh2,'staffProfiles/fh1'))));
await t('co-administrator reads all employment records', assertSucceeds(getDocs(collection(co,'staffProfiles'))));
await t('employee cannot change own employment record', assertFails(updateDoc(doc(fh,'staffProfiles/fh1'), {employmentStatus:'active'})));

// Emergency and private contacts.
await t('employee reads own emergency contact', assertSucceeds(getDoc(doc(fh,'staffPrivate/fh1'))));
await t('another employee cannot read someone\'s emergency contact', assertFails(getDoc(doc(fh2,'staffPrivate/fh1'))));
await t('supervisor cannot read the emergency contact of their people', assertFails(getDoc(doc(sup,'staffPrivate/fh1'))));
await t('Financial Staff cannot read emergency contacts', assertFails(getDoc(doc(fin,'staffPrivate/fh1'))));
await t('nobody can list all private contacts except HR', assertFails(getDocs(collection(fh,'staffPrivate'))));
await t('owner reads emergency contacts', assertSucceeds(getDoc(doc(owner,'staffPrivate/fh1'))));
await t('co-administrator reads emergency contacts', assertSucceeds(getDocs(collection(co,'staffPrivate'))));
await t('nobody writes private contacts directly (not even the person)', assertFails(setDoc(doc(fh,'staffPrivate/fh1'), {emergencyName:'x'})));

// HR notes.
await t('employee cannot read HR notes about themselves', assertFails(getDoc(doc(fh,'staffConfidential/fh1'))));
await t('supervisor cannot read HR notes', assertFails(getDoc(doc(sup,'staffConfidential/fh1'))));
await t('owner reads HR notes', assertSucceeds(getDoc(doc(owner,'staffConfidential/fh1'))));

// Profile history.
await t('employee reads own non-confidential history', assertSucceeds(getDocs(query(collection(fh,'staffHistory'), where('uid','==','fh1'), where('confidential','==',false)))));
await t('employee cannot read the confidential lines of their own history', assertFails(getDoc(doc(fh,'staffHistory/h2'))));
await t('employee cannot read a colleague\'s history', assertFails(getDoc(doc(fh,'staffHistory/h3'))));
await t('owner reads all history', assertSucceeds(getDocs(collection(owner,'staffHistory'))));
await t('nobody writes history directly', assertFails(setDoc(doc(owner,'staffHistory/h9'), {uid:'fh1', confidential:false})));

// Payroll stays separate.
await t('supervisor cannot read the pay of someone they supervise', assertFails(getDoc(doc(sup,'payrollEmployees/p1'))));
await t('employee cannot list payroll', assertFails(getDocs(collection(fh2,'payrollEmployees'))));

// Staff ID badges: verification tokens are readable only by the
// administrator and co-administrator, and only the server writes them.
await t('owner reads staff badges', assertSucceeds(getDocs(collection(owner,'staffBadges'))));
await t('co-administrator reads staff badges', assertSucceeds(getDoc(doc(co,'staffBadges/fh1'))));
await t('employee cannot read even their own badge token', assertFails(getDoc(doc(fh,'staffBadges/fh1'))));
await t('supervisor cannot list badges', assertFails(getDocs(collection(sup,'staffBadges'))));
await t('visitor cannot read badges', assertFails(getDoc(doc(visitor,'staffBadges/fh1'))));
await t('nobody writes badges directly (not even the owner)', assertFails(setDoc(doc(owner,'staffBadges/fh2'), {uid:'fh2', token:'x', active:true})));
await t('nobody revives a badge directly', assertFails(updateDoc(doc(co,'staffBadges/fh1'), {active:true, token:'y'})));

await env.cleanup();
console.log(fails ? fails+' FAILED' : 'All staff directory rules passed.');
process.exit(fails ? 1 : 0);
