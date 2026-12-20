// Employee directory (functions/staffdir.js, and the parts of roles.js and
// payroll.js it touches): creating and editing profiles, departments,
// supervisors, deactivating without deleting, private contacts, history and
// employee IDs. Runs the real code with a fake database and a fake sign-in
// service. No network, no real people.
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-kenokip';
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: 'demo-kenokip', storageBucket: 'demo-kenokip.appspot.com' });
const path = require('path');
const F = (m) => path.join(__dirname, '..', '..', 'functions', m);
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }
async function errOf(p){ try { await p; return null; } catch (e) { return e; } }

(async function(){
  const NOW = Math.floor(Date.now() / 1000);
  // ---- Fake database ------------------------------------------------------------
  const DEL = { __del: true };
  const docs = {};
  let autoId = 0;
  function merge(old, v){ const o = Object.assign({}, old || {}); Object.keys(v).forEach(k => { if (v[k] === DEL) delete o[k]; else o[k] = v[k]; }); return o; }
  function docRef(p){ return { id: p.split('/').pop(), path: p,
    get: async () => ({ exists: p in docs, id: p.split('/').pop(), ref: docRef(p), data: () => docs[p] }),
    set: async (v, o) => { docs[p] = (o && o.merge) ? merge(docs[p], v) : merge({}, v); },
    delete: async () => { delete docs[p]; },
    collection: (c) => coll(p + '/' + c) }; }
  const inColl = (c) => Object.keys(docs).filter(k => k.startsWith(c + '/') && k.split('/').length === c.split('/').length + 1).map(k => ({ id: k.split('/').pop(), ref: docRef(k), data: () => docs[k] }));
  function coll(c){ return { doc: (id) => docRef(c + '/' + id),
    add: async (v) => { const id = 'a' + (++autoId); docs[c + '/' + id] = merge({}, v); return docRef(c + '/' + id); },
    where: (f, op, val) => ({ get: async () => { const d = inColl(c).filter(x => x.data()[f] === val); return { docs: d, size: d.length, forEach: (fn) => d.forEach(fn) }; } }),
    get: async () => { const d = inColl(c); return { docs: d, size: d.length, forEach: (fn) => d.forEach(fn) }; } }; }
  const db = { collection: coll, runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, v, o) => r.set(v, o) }) };
  const authUsers = {
    owner: { uid: 'owner', email: 'owner@example.test', customClaims: { role: 'administrator' } },
    co: { uid: 'co', email: 'co@example.test', customClaims: { role: 'coadmin' } },
    sup: { uid: 'sup', email: 'sup@example.test', customClaims: { role: 'employee', jobTitle: 'supervisor' } },
    hand: { uid: 'hand', email: 'hand@example.test', customClaims: { role: 'employee', jobTitle: 'farmhand' } },
    hand2: { uid: 'hand2', email: 'hand2@example.test', customClaims: { role: 'employee', jobTitle: 'farmhand' } },
  };
  const revoked = [];
  let created = 0;
  const admin = {
    auth: () => ({
      getUser: async (uid) => { if (!authUsers[uid]) throw new Error('no user'); return authUsers[uid]; },
      updateUser: async (uid, v) => { Object.assign(authUsers[uid], v); },
      revokeRefreshTokens: async (uid) => { revoked.push(uid); },
      createUser: async (v) => { if (Object.values(authUsers).some(u => u.email === v.email)) { const er = new Error('exists'); er.code = 'auth/email-already-exists'; throw er; } const uid = 'new' + (++created); authUsers[uid] = { uid, email: v.email, customClaims: {} }; return authUsers[uid]; },
      setCustomUserClaims: async (uid, c) => { authUsers[uid].customClaims = c; },
      deleteUser: async (uid) => { delete authUsers[uid]; },
    }),
    firestore: { FieldValue: { delete: () => DEL, serverTimestamp: () => 'ts' } },
  };
  docs['users/owner'] = { role: 'administrator', email: 'owner@example.test', name: 'Owner' };
  docs['users/co'] = { role: 'coadmin', email: 'co@example.test', name: 'Co Admin' };
  docs['users/sup'] = { role: 'employee', jobTitle: 'supervisor', email: 'sup@example.test', name: 'Sam Supervisor' };
  docs['users/hand'] = { role: 'employee', jobTitle: 'farmhand', email: 'hand@example.test', name: 'Hana Hand' };
  docs['users/hand2'] = { role: 'employee', jobTitle: 'farmhand', email: 'hand2@example.test', name: 'Harry Hand' };
  // An older record: emergency contact and HR notes on the employment record.
  docs['staffProfiles/hand'] = { department: 'Poultry', leaveDays: 21, emergencyName: 'Made Up Relative', emergencyPhone: '+254 711 000 000', notes: 'Made-up HR note' };
  // Payroll already numbered Hana.
  docs['payrollEmployees/p1'] = { uid: 'hand', name: 'Hana Hand', employeeNo: 'KF-EMP-001', rate: 20000 };
  docs['meta/payrollCounters'] = { employee: 1 };
  const audits = [];
  const platformFake = { audit: async (a, action, detail) => audits.push({ action, detail }), allow: async () => true, MAIL_SECRETS: [] };
  require(F('accountsec.js'))(admin, db, platformFake, {}, { checkCode: async () => 'app' });
  const made = require(F('staffdir.js'))(admin, db, platformFake).triggers;
  const req = (uid, token, data) => ({ auth: { uid, token: Object.assign({ email: (authUsers[uid] || {}).email, auth_time: NOW - 60 }, token) }, data: data || {}, rawRequest: { headers: {}, ip: '203.0.113.5' } });
  const OWN = { role: 'administrator' }, CO = { role: 'coadmin' }, SUP = { role: 'employee', jobTitle: 'supervisor' }, HAND = { role: 'employee', jobTitle: 'farmhand' };
  const history = (uid) => Object.keys(docs).filter(k => k.startsWith('staffHistory/')).map(k => docs[k]).filter(h => h.uid === uid);

  // ---- Older records are tidied up once -----------------------------------------
  let r = await made.migrateStaffDirectory.run(req('owner', OWN));
  check('migration: moves the emergency contact off the record the employee reads', !('emergencyName' in docs['staffProfiles/hand']) && docs['staffPrivate/hand'].emergencyName === 'Made Up Relative');
  check('migration: moves HR notes to the HR-only record', !('notes' in docs['staffProfiles/hand']) && docs['staffConfidential/hand'].notes === 'Made-up HR note');
  check('migration: the free-text department becomes a department', docs['users/hand'].department && docs['meta/departments'].list.some(d => d.id === docs['users/hand'].department && d.name === 'Poultry'));
  check('migration: the suggested departments are there', docs['meta/departments'].list.some(d => d.name === 'Veterinary and Animal Health'));
  check('migration: Hana keeps her payroll employee ID (no second ID)', docs['users/hand'].employeeNo === 'KF-EMP-001');
  const ids = ['owner', 'co', 'sup', 'hand', 'hand2'].map(u => docs['users/' + u].employeeNo);
  check('migration: everyone gets an employee ID, no two the same', ids.every(Boolean) && new Set(ids).size === ids.length);
  r = await made.migrateStaffDirectory.run(req('owner', OWN));
  check('migration: running it again changes nothing', r.moved === 0 && r.numbered === 0 && docs['staffPrivate/hand'].emergencyName === 'Made Up Relative');
  let e = await errOf(made.migrateStaffDirectory.run(req('hand', HAND)));
  check('migration: only the owner / co-administrator', e && e.code === 'permission-denied');

  // ---- Departments ----------------------------------------------------------------
  const list = docs['meta/departments'].list.map(d => Object.assign({}, d));
  const poultry = list.find(d => d.name === 'Poultry Operations');
  poultry.headUid = 'sup';
  r = await made.saveDepartments.run(req('co', CO, { departments: list.concat([{ name: 'Hatchery', parentId: poultry.id }]) }));
  const hatch = r.departments.find(d => d.name === 'Hatchery');
  check('departments: co-administrator adds one, inside another', hatch && hatch.parentId === poultry.id);
  e = await errOf(made.saveDepartments.run(req('co', CO, { departments: list.concat([{ name: 'poultry operations' }]) })));
  check('departments: two with the same name are refused', e && e.code === 'invalid-argument');
  e = await errOf(made.saveDepartments.run(req('co', CO, { departments: r.departments.map(d => d.id === poultry.id ? Object.assign({}, d, { parentId: hatch.id }) : d) })));
  check('departments: a loop (A inside B inside A) is refused', e && /inside itself/.test(e.message));
  e = await errOf(made.saveDepartments.run(req('sup', SUP, { departments: list })));
  check('departments: a supervisor cannot change them', e && e.code === 'permission-denied');
  check('departments: the change is in the activity log', audits.some(a => a.action === 'departments-changed'));

  // ---- Creating, editing, assigning ------------------------------------------------
  const hand2Before = Object.assign({}, docs['users/hand2']);
  r = await made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'hand2', position: 'Poultry attendant', department: poultry.id, sector: 'poultry', supervisorUid: 'sup',
    workPhone: '+254 700 000 002', startDate: '2026-01-05', employmentStatus: 'probation', emergencyName: 'Made Up Parent', emergencyPhone: '0722 000 000', emergencyRelation: 'Parent', notes: 'Made-up note' }));
  check('edit: profile saved with job title, department, work area, supervisor, work phone', docs['users/hand2'].position === 'Poultry attendant' && docs['users/hand2'].department === poultry.id && docs['users/hand2'].sector === 'poultry' && docs['users/hand2'].supervisorUid === 'sup' && docs['users/hand2'].workPhone === '+254 700 000 002');
  check('edit: employment status and start date on the employment record', docs['staffProfiles/hand2'].employmentStatus === 'probation' && docs['staffProfiles/hand2'].startDate === '2026-01-05');
  check('edit: emergency contact stored privately, not on the directory card', docs['staffPrivate/hand2'].emergencyRelation === 'Parent' && !JSON.stringify(docs['users/hand2']).includes('Made Up Parent'));
  check('edit: the supervisor (and department head) are recorded as leads', JSON.stringify(docs['staffProfiles/hand2'].leadUids) === JSON.stringify(['sup']));
  const h2 = history('hand2');
  check('history: department, job title, supervisor and status changes recorded', ['department', 'position', 'supervisor', 'status'].every(k => h2.some(h => h.kind === k)));
  check('history: who made each change and when', h2.every(h => h.byUid === 'owner' && h.byName === 'Owner' && h.atMs > 0));
  check('history: supervisor shown by name', h2.some(h => h.kind === 'supervisor' && h.to === 'Sam Supervisor'));
  check('history: private contact and HR-note changes are confidential and hold no values', h2.filter(h => h.kind === 'private-contact' || h.kind === 'notes').every(h => h.confidential === true) && !JSON.stringify(h2).includes('0722') && !JSON.stringify(h2).includes('Made-up note'));
  check('audit log entry for the change, without private details', audits.some(a => /^employee-(profile-updated|status-changed)$/.test(a.action) && /hand2|Harry/.test(a.detail) && !/0722|Made Up Parent/.test(a.detail)));
  check('no change to the role or sign-in', docs['users/hand2'].role === hand2Before.role && docs['users/hand2'].jobTitle === 'farmhand' && !authUsers.hand2.disabled);
  r = await made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'hand2', position: 'Poultry attendant' }));
  check('saving without changes adds no history', r.changed === 0 && history('hand2').length === h2.length);

  e = await errOf(made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'hand2', department: 'no-such-dept' })));
  check('department must exist', e && e.code === 'invalid-argument');
  e = await errOf(made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'hand2', workPhone: 'call me maybe' })));
  check('a phone number that isn\'t one is refused', e && e.code === 'invalid-argument');
  e = await errOf(made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'hand2', supervisorUid: 'hand2' })));
  check('nobody supervises themselves', e && /own supervisor/.test(e.message));
  e = await errOf(made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'sup', supervisorUid: 'hand2' })));
  check('a reporting loop is refused (Sam supervises Harry, so Harry can\'t supervise Sam)', e && /loop/.test(e.message));
  e = await errOf(made.saveEmployeeProfile.run(req('sup', SUP, { uid: 'hand2', position: 'Boss' })));
  check('a supervisor cannot edit profiles', e && e.code === 'permission-denied');
  e = await errOf(made.saveEmployeeProfile.run(req('hand', HAND, { uid: 'hand', employmentStatus: 'active' })));
  check('an employee cannot edit their own profile record', e && e.code === 'permission-denied');
  e = await errOf(made.saveEmployeeProfile.run(req('co', CO, { uid: 'owner', position: 'x' })));
  check('a co-administrator cannot change the owner\'s profile', e && e.code === 'permission-denied');

  // Department head becomes a lead.
  const list2 = docs['meta/departments'].list.map(d => d.id === poultry.id ? Object.assign({}, d, { headUid: 'co' }) : d);
  await made.saveDepartments.run(req('owner', OWN, { departments: list2 }));
  check('a new department head becomes a lead of that department\'s people', docs['staffProfiles/hand2'].leadUids.indexOf('co') >= 0 && docs['staffProfiles/hand2'].leadUids.indexOf('sup') >= 0);

  // ---- Supervisors: operational info only ------------------------------------------
  r = await made.updateOperationalInfo.run(req('sup', SUP, { uid: 'hand2', sector: 'feed' }));
  check('supervisor changes the work area of someone they supervise', docs['users/hand2'].sector === 'feed' && history('hand2').some(h => h.kind === 'sector' && h.byUid === 'sup'));
  e = await errOf(made.updateOperationalInfo.run(req('sup', SUP, { uid: 'hand', sector: 'feed' })));
  check('…but not of someone they don\'t lead', e && e.code === 'permission-denied');
  e = await errOf(made.updateOperationalInfo.run(req('hand', HAND, { uid: 'hand2', sector: 'dairy' })));
  check('an ordinary employee cannot change a colleague\'s work area', e && e.code === 'permission-denied');

  // ---- Own contacts ----------------------------------------------------------------
  r = await made.updateMyContacts.run(req('hand', HAND, { workPhone: '+254 700 000 003', emergencyName: 'Made Up Friend', emergencyPhone: '+254 733 000 000', emergencyRelation: 'Friend' }));
  check('an employee updates their own emergency contact and work phone', docs['staffPrivate/hand'].emergencyName === 'Made Up Friend' && docs['users/hand'].workPhone === '+254 700 000 003');
  check('…the history says it changed, without the details', history('hand').some(h => h.kind === 'private-contact' && h.confidential === false && !/733|Friend/.test(JSON.stringify(h))));
  e = await errOf(made.updateMyContacts.run({ auth: null, data: { emergencyName: 'x' } }));
  check('signed-out people cannot change contacts', e && e.code === 'unauthenticated');

  // ---- Deactivating -----------------------------------------------------------------
  docs['security/owner'] = {};
  r = await made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'hand2', employmentStatus: 'left', reason: 'Moved away' }));
  check('deactivate: sign-in switched off and sessions ended', authUsers.hand2.disabled === true && revoked.indexOf('hand2') >= 0);
  check('deactivate: records kept — profile, private contacts and history still there', docs['users/hand2'] && docs['users/hand2'].inactive === true && docs['staffPrivate/hand2'] && history('hand2').length > 3);
  check('deactivate: last working day filled in', /^\d{4}-\d{2}-\d{2}$/.test(docs['staffProfiles/hand2'].endDate));
  check('deactivate: status change in history with the reason', history('hand2').some(h => h.kind === 'status' && h.to === 'Left the farm' && h.reason === 'Moved away'));
  check('deactivate: payroll record untouched', docs['payrollEmployees/p1'].rate === 20000);
  r = await made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'hand2', employmentStatus: 'active' }));
  check('reactivate: sign-in back on, marked active again', authUsers.hand2.disabled === false && docs['users/hand2'].inactive === false && docs['users/hand2'].disabled === false);
  docs['security/owner'] = { totpSecret: 'X' };
  e = await errOf(made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'hand2', employmentStatus: 'suspended' })));
  check('closing an account needs the authenticator code (step-up)', e && e.details && e.details.reason === 'step-up' && !authUsers.hand2.disabled);
  docs['security/owner'] = {};
  e = await errOf(made.saveEmployeeProfile.run(req('owner', OWN, { uid: 'owner', employmentStatus: 'left' })));
  check('the owner cannot close their own account', e && e.code === 'invalid-argument');

  // ---- Manage team → Remove keeps the records ------------------------------------------
  const roles = require(F('roles.js'))(admin, db);
  docs['payrollEmployees/p2'] = { name: 'Pat Payroll', email: 'pat@example.test', employeeNo: 'KF-EMP-050', rate: 15000 };
  r = await roles.createStaffAccount.run(req('owner', OWN, { email: 'pat@example.test', password: 'long-enough-1', role: 'employee', jobTitle: 'farmhand', name: 'Pat Payroll' }));
  check('create: a new team member with the same email as a payroll record is linked to it (one person, one ID)', docs['users/' + r.uid].employeeNo === 'KF-EMP-050' && docs['payrollEmployees/p2'].uid === r.uid);
  check('create: starts as Active', docs['staffProfiles/' + r.uid].employmentStatus === 'active');
  const r2 = await roles.createStaffAccount.run(req('owner', OWN, { email: 'new.person@example.test', password: 'long-enough-1', role: 'employee', jobTitle: 'vet', name: 'New Person' }));
  check('create: someone without a payroll record gets the next ID', /^KF-EMP-\d{3}$/.test(docs['users/' + r2.uid].employeeNo) && docs['users/' + r2.uid].employeeNo !== 'KF-EMP-050');
  e = await errOf(roles.createStaffAccount.run(req('owner', OWN, { email: 'hand@example.test', password: 'long-enough-1', role: 'employee', jobTitle: 'farmhand' })));
  check('create: an email that already has an account is refused (no duplicate profile)', e && e.code === 'already-exists');
  await roles.deleteStaffAccount.run(req('owner', OWN, { uid: r.uid }));
  check('remove: the team record stays, marked as left', docs['users/' + r.uid] && docs['users/' + r.uid].inactive === true && docs['users/' + r.uid].disabled === true);
  check('remove: the sign-in is switched off, not deleted (can be reopened)', authUsers[r.uid] && authUsers[r.uid].disabled === true);
  check('remove: payroll record kept', docs['payrollEmployees/p2'] && docs['payrollEmployees/p2'].rate === 15000);
  check('remove: status change in history', history(r.uid).some(h => h.kind === 'status' && h.to === 'Left the farm'));

  // ---- Payroll uses the directory's ID ------------------------------------------------
  const payroll = require(F('payroll.js'))(admin, db, platformFake).triggers;
  const pr = await payroll.savePayrollEmployee.run(req('owner', OWN, { name: 'New Person', uid: r2.uid, rate: 30000, payFrequency: 'monthly' }));
  check('payroll: adding someone who has an account uses their directory ID', pr && pr.ok && Object.keys(docs).filter(k => k.startsWith('payrollEmployees/')).map(k => docs[k]).some(p => p.uid === r2.uid && p.employeeNo === docs['users/' + r2.uid].employeeNo));

  console.log(failed ? failed + ' FAILED' : 'All staff directory checks passed.');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
