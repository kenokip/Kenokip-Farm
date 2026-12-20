// P1 hardening (December 2026): farm settings are the owner's and
// co-admin's to change; photo attachments follow record roles.
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'fs';
import { doc, setDoc, updateDoc, getDoc } from 'firebase/firestore';
import { ref, uploadBytes, getBytes, deleteObject, listAll } from 'firebase/storage';
const env = await initializeTestEnvironment({ projectId: 'demo-kenokip-p1',
  firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:8181 },
  storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:9199 } });
// Test tokens are signed in "now" (the library's default sign-in time is
// 1970, which the 12-hour session limit in the rules treats as expired).
{ const _ac = env.authenticatedContext.bind(env); env.authenticatedContext = (uid, t) => _ac(uid, Object.assign({ iat: Math.floor(Date.now() / 1000) }, t || {})); }
let fails = 0;
async function t(name, p){ try{ await p; console.log('PASS '+name); }catch(e){ fails++; console.log('FAIL '+name+' — '+String(e.message).slice(0,140)); } }
const settings = { about:{bio:'x'}, rules:{eggPriceTray:450, payDay:28, workStart:'07:00'}, workHours:{start:'07:00'}, vaccineSchedule:[{day:7}],
  currencies:{KES:{symbol:'KSh',rate:1}}, displayCurrency:'KES', language:'en', expenseCategories:['Feed'], incomeCategories:['Egg Sales'], sectorTargets:{} };
const reset = () => env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(),'farms/kenokip'), { version:1, settings, eggs:[], flock:[] }); });
const ctx = (uid, claims) => env.authenticatedContext(uid, claims);
const owner = ctx('owner', {role:'administrator'}), co = ctx('co1', {role:'coadmin'});
const fh = ctx('fh1', {role:'employee', jobTitle:'farmhand'}), sup = ctx('sup1', {role:'employee', jobTitle:'supervisor'});
const vet = ctx('vet1', {role:'employee', jobTitle:'vet'}), fin = ctx('fin1', {role:'employee', jobTitle:'financial'});
const tech = ctx('tech1', {role:'employee', jobTitle:'technician'});
const farm = c => doc(c.firestore(), 'farms/kenokip');

// ---- Farm settings
await reset();
await t('farmhand cannot change egg prices', assertFails(updateDoc(farm(fh), {'settings.rules.eggPriceTray': 1})));
await t('supervisor cannot change pay day', assertFails(updateDoc(farm(sup), {'settings.rules.payDay': 1})));
await t('farmhand cannot change working hours', assertFails(updateDoc(farm(fh), {'settings.workHours.start': '09:00'})));
await t('vet cannot change the vaccine schedule', assertFails(updateDoc(farm(vet), {'settings.vaccineSchedule': []})));
await t('financial staff cannot change currency rates', assertFails(updateDoc(farm(fin), {'settings.currencies.KES.rate': 2})));
await t('farmhand cannot switch everyone\'s language', assertFails(updateDoc(farm(fh), {'settings.language': 'sw'})));
await t('farmhand cannot add a new settings field', assertFails(updateDoc(farm(fh), {'settings.newThing': 1})));
await t('farmhand cannot slip a settings change in with eggs', assertFails(updateDoc(farm(fh), {eggs:[{id:'e1',total:3}], 'settings.rules.eggPriceTray': 1})));
await t('farmhand can still log eggs', assertSucceeds(updateDoc(farm(fh), {eggs:[{id:'e1',total:3}]})));
await t('farmhand can add an expense category', assertSucceeds(updateDoc(farm(fh), {'settings.expenseCategories': ['Feed','Transport']})));
await t('supervisor can add an income category', assertSucceeds(updateDoc(farm(sup), {'settings.incomeCategories': ['Egg Sales','Manure']})));
await t('technician cannot change settings', assertFails(updateDoc(farm(tech), {'settings.about.bio': 'y'})));
await t('owner can change egg prices', assertSucceeds(updateDoc(farm(owner), {'settings.rules.eggPriceTray': 500})));
await t('co-admin can change working hours', assertSucceeds(updateDoc(farm(co), {'settings.workHours.start': '06:30'})));
await t('a whole-document save by a farmhand with unchanged settings works', assertSucceeds(setDoc(farm(fh),
  { version:1, settings:{...settings, rules:{eggPriceTray:500, payDay:28, workStart:'07:00'}, workHours:{start:'06:30'}, expenseCategories:['Feed','Transport'], incomeCategories:['Egg Sales','Manure']}, eggs:[{id:'e1',total:3},{id:'e2',total:4}], flock:[] })));

// ---- Photo attachments
const img = new Uint8Array([1,2,3]);
const up = (c, path, by) => uploadBytes(ref(c.storage(), path), img, {contentType:'image/jpeg', customMetadata: by===undefined ? undefined : {uploadedBy: by}});
await env.withSecurityRulesDisabled(async c => {
  await uploadBytes(ref(c.storage(), 'attachments/expense/x1/old.jpg'), img, {contentType:'image/jpeg'});   // before uploader stamps
  await uploadBytes(ref(c.storage(), 'attachments/expense/x1/fh.jpg'), img, {contentType:'image/jpeg', customMetadata:{uploadedBy:'fh1'}});
  await uploadBytes(ref(c.storage(), 'attachments/health/h1/vet.jpg'), img, {contentType:'image/jpeg', customMetadata:{uploadedBy:'vet1'}});
});
await t('farmhand can attach an expense photo', assertSucceeds(up(fh, 'attachments/expense/x2/a.jpg', 'fh1')));
await t('an upload must be stamped with its own uploader', assertFails(up(fh, 'attachments/expense/x2/b.jpg', 'owner')));
await t('an upload without a stamp is refused', assertFails(up(fh, 'attachments/expense/x2/c.jpg')));
await t('vet cannot attach expense photos', assertFails(up(vet, 'attachments/expense/x2/d.jpg', 'vet1')));
await t('vet can attach a health photo', assertSucceeds(up(vet, 'attachments/health/h2/a.jpg', 'vet1')));
await t('farmhand cannot attach a health photo', assertFails(up(fh, 'attachments/health/h2/b.jpg', 'fh1')));
await t('farmhand can attach an animal photo', assertSucceeds(up(fh, 'attachments/animal/cattle~a1/a.jpg', 'fh1')));
await t('technician cannot attach photos', assertFails(up(tech, 'attachments/animal/cattle~a1/b.jpg', 'tech1')));
await t('financial staff can view expense photos', assertSucceeds(getBytes(ref(fin.storage(), 'attachments/expense/x1/fh.jpg'))));
await t('vet cannot fetch expense photos', assertFails(getBytes(ref(vet.storage(), 'attachments/expense/x1/fh.jpg'))));
await t('nobody overwrites an existing photo', assertFails(up(fh, 'attachments/expense/x1/fh.jpg', 'fh1')));
await t('supervisor cannot delete a farmhand\'s photo', assertFails(deleteObject(ref(sup.storage(), 'attachments/expense/x1/fh.jpg'))));
await t('staff cannot delete an old unstamped photo', assertFails(deleteObject(ref(fh.storage(), 'attachments/expense/x1/old.jpg'))));
await t('farmhand can delete their own photo', assertSucceeds(deleteObject(ref(fh.storage(), 'attachments/expense/x1/fh.jpg'))));
await t('staff cannot list attachment folders', assertFails(listAll(ref(sup.storage(), 'attachments/expense/x1'))));
await t('owner can list attachment folders', assertSucceeds(listAll(ref(owner.storage(), 'attachments/expense/x1'))));
await t('co-admin can delete any photo', assertSucceeds(deleteObject(ref(co.storage(), 'attachments/expense/x1/old.jpg'))));

// ---- Deleting farm records and mass-delete protection
const many = n => Array.from({length:n}, (_, i) => ({id:'r'+i, date:'2026-12-01', total:i}));
const herd = n => Array.from({length:n}, (_, i) => ({id:'c'+i, name:'Cow '+i}));
const resetDel = (deleteWho) => env.withSecurityRulesDisabled(async c => {
  const db = c.firestore();
  await setDoc(doc(db,'farms/kenokip'), { version:1, settings, eggs: many(20), flock: herd(8), healthRecords: many(10), trash: [],
    livestock: { cattle: { herd: [], animals: herd(12), journal: [] } } });
  await setDoc(doc(db,'meta/securitySettings'), { deleteWho });
});
await resetDel('everyone');
await t('farmhand can delete one egg entry and move it to Trash', assertSucceeds(updateDoc(farm(fh), {eggs: many(19), trash:[{id:'t1', type:'egg', record:{id:'r19'}}]})));
await t('farmhand can delete up to 5 at once', assertSucceeds(updateDoc(farm(fh), {eggs: many(14)})));
await t('farmhand cannot delete 6 or more in one save', assertFails(updateDoc(farm(fh), {eggs: many(8)})));
await t('farmhand cannot empty the flock', assertFails(updateDoc(farm(fh), {flock: []})));
await t('farmhand cannot empty the cattle register', assertFails(updateDoc(farm(fh), {'livestock.cattle.animals': []})));
await t('vet cannot wipe the health history', assertFails(updateDoc(farm(vet), {healthRecords: many(2)})));
await t('vet can delete one health record', assertSucceeds(updateDoc(farm(vet), {healthRecords: many(9)})));
await t('owner can remove many records (archiving)', assertSucceeds(updateDoc(farm(owner), {eggs: []})));
await resetDel('supervisors');
await t('with "supervisors" set: farmhand cannot delete', assertFails(updateDoc(farm(fh), {eggs: many(19), trash:[{id:'t2'}]})));
await t('with "supervisors" set: farmhand cannot change Trash', assertFails(updateDoc(farm(fh), {trash:[{id:'t3'}]})));
await t('with "supervisors" set: supervisor can delete', assertSucceeds(updateDoc(farm(sup), {eggs: many(19), trash:[{id:'t4'}]})));
await t('with "supervisors" set: farmhand can still add records', assertSucceeds(updateDoc(farm(fh), {eggs: many(21)})));
await resetDel('owner');
await t('with "owner" set: supervisor cannot delete', assertFails(updateDoc(farm(sup), {eggs: many(19)})));
await t('with "owner" set: co-admin can delete', assertSucceeds(updateDoc(farm(co), {eggs: many(19)})));
// Backup files and the backup list are server-only: no browser, not even the owner's, can read, replace or delete them.
await env.withSecurityRulesDisabled(async c => { await uploadBytes(ref(c.storage(), 'backups/2026-12-20_1_manual.json.gz'), img); await setDoc(doc(c.firestore(), 'backupIndex/x'), { sha256: 'a' }); });
await t('backup file: owner cannot read it directly', assertFails(getBytes(ref(owner.storage(), 'backups/2026-12-20_1_manual.json.gz'))));
await t('backup file: owner cannot replace it', assertFails(uploadBytes(ref(owner.storage(), 'backups/2026-12-20_1_manual.json.gz'), img)));
await t('backup file: owner cannot delete it', assertFails(deleteObject(ref(owner.storage(), 'backups/2026-12-20_1_manual.json.gz'))));
await t('backup folder: nobody can list it', assertFails(listAll(ref(co.storage(), 'backups'))));
await t('backup list (fingerprints): owner cannot change it', assertFails(setDoc(doc(owner.firestore(), 'backupIndex/x'), { sha256: 'b' })));
await t('restore status: owner and co-admin can read it', assertSucceeds(getDoc(doc(co.firestore(), 'meta/restoreStatus'))));
await t('restore status: staff cannot read it', assertFails(getDoc(doc(fin.firestore(), 'meta/restoreStatus'))));
await t('restore status: nobody can write it', assertFails(setDoc(doc(owner.firestore(), 'meta/restoreStatus'), { inProgress: false })));

await env.cleanup();
console.log(fails ? fails + ' failed' : 'All P1 rule checks passed.');
process.exit(fails ? 1 : 0);
