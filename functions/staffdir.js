// Employee directory: profiles, departments, contacts and profile history.
//
// Where each piece of an employee's information lives, and who can read it
// (the database rules enforce the same — see firestore.rules):
//
//   users/{uid}             the directory card: name, photo, employee ID,
//                           job title (position), department, work area,
//                           work phone and email, supervisor. The whole
//                           team reads it (messages, directory).
//   staffProfiles/{uid}     employment record: status, start / end date,
//                           contract, leave days. HR (owner and
//                           co-administrators), the person, and their
//                           supervisor or department head.
//   staffPrivate/{uid}      personal phone and email, emergency contact.
//                           HR and the person only. Never other employees.
//   staffConfidential/{uid} HR notes. HR only — not even the person.
//   staffHistory/{id}       who changed what, when. HR reads all; the
//                           person reads their own non-confidential lines.
//   meta/departments        departments, their heads and parent department.
//
// Pay is never here: payroll keeps it in payrollEmployees (payroll.js),
// with its own permissions. The employee ID is shared: payroll and the
// directory take numbers from the same counter, and an account linked to a
// payroll record keeps that record's number, so nobody gets two IDs.
//
// Nobody is deleted for leaving: "Left" disables their sign-in and hides
// them from the everyday directory, and every record stays.
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const accountsec = require('./accountsec');

const STATUSES = ['active', 'probation', 'on-leave', 'suspended', 'left'];
const STATUS_LABEL = { active: 'Active', probation: 'On probation', 'on-leave': 'On leave', suspended: 'Suspended', left: 'Left the farm' };
// Statuses that close the account (no sign-in).
const CLOSED = { suspended: 1, left: 1 };
const CONTRACTS = ['permanent', 'contract', 'casual', 'intern'];
const SECTORS = ['poultry', 'dairy', 'beef', 'goatsheep', 'pigs', 'rabbits', 'horses', 'crops', 'feed', 'animal-health', 'office', 'maintenance', 'security', 'general'];
const SECTOR_LABEL = { poultry: 'Poultry', dairy: 'Dairy', beef: 'Beef & ranch', goatsheep: 'Goats & sheep', pigs: 'Pigs', rabbits: 'Rabbits', horses: 'Horses', crops: 'Crops', feed: 'Feed store', 'animal-health': 'Animal health', office: 'Office', maintenance: 'Maintenance', security: 'Security', general: 'General farm work' };
// Suggested departments. Examples only: the owner renames, adds or retires
// them in the app; nothing depends on these names.
const DEFAULT_DEPARTMENTS = ['Farm Administration', 'Poultry Operations', 'Dairy Operations', 'Livestock and Ranch Operations',
  'Veterinary and Animal Health', 'Finance and Accounting', 'Human Resources', 'Technology and Automation', 'Sales and Marketing', 'Security and Maintenance'];
const MAX_DEPARTMENTS = 60;

function str(v, n) { return String(v == null ? '' : v).trim().slice(0, n || 80); }
function isoDate(v) { const s = String(v || ''); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; }
function slug(name) { return str(name, 40).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'dept'; }
function cleanPhone(v, label) {
  const s = str(v, 30);
  if (!s) return '';
  if (!/^\+?[0-9 ()-]{7,20}$/.test(s) || s.replace(/\D/g, '').length < 7) throw new HttpsError('invalid-argument', (label || 'That phone number') + ' doesn\'t look right. Use digits, spaces and an optional + at the start.');
  return s;
}
function cleanEmail(v, label) {
  const s = str(v, 120).toLowerCase();
  if (!s) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpsError('invalid-argument', (label || 'That email address') + ' doesn\'t look right.');
  return s;
}
function has(d, k) { return d && Object.prototype.hasOwnProperty.call(d, k) && d[k] !== undefined; }

// One counter for employee IDs, shared with payroll (KF-EMP-001, …).
async function nextEmployeeNo(db) {
  const ref = db.collection('meta').doc('payrollCounters');
  return db.runTransaction(async function (tx) {
    const s = await tx.get(ref);
    const n = (s.exists ? (s.data().employee || 0) : 0) + 1;
    tx.set(ref, { employee: n }, { merge: true });
    return 'KF-EMP-' + String(n).padStart(3, '0');
  });
}
// The employee ID for an account: the one it already has, else the one on
// its payroll record, else a new one.
async function employeeNoFor(db, uid, userData) {
  if (userData && userData.employeeNo) return userData.employeeNo;
  try {
    const p = await db.collection('payrollEmployees').where('uid', '==', uid).get();
    const withNo = p.docs.map(function (d) { return d.data(); }).find(function (x) { return x.employeeNo; });
    if (withNo) return withNo.employeeNo;
  } catch (e) { logger.warn('payroll lookup for employee ID failed', e); }
  return nextEmployeeNo(db);
}

module.exports = function (admin, db, platform) {
  const audit = function (auth, action, detail) { return platform && platform.audit ? platform.audit(auth, action, detail) : null; };
  const USERS = db.collection('users'), PROFILES = db.collection('staffProfiles'), PRIVATE = db.collection('staffPrivate');
  const CONFIDENTIAL = db.collection('staffConfidential'), HISTORY = db.collection('staffHistory');
  const DEPTS = db.collection('meta').doc('departments');
  const del = function () { return admin.firestore.FieldValue.delete(); };

  function requireTeam(request) {
    const a = request.auth;
    if (!a) throw new HttpsError('unauthenticated', 'Sign in first.');
    if (['administrator', 'coadmin', 'employee'].indexOf(a.token.role) < 0) throw new HttpsError('permission-denied', 'Only team members can do that.');
    return a;
  }
  // HR = the owner and co-administrators (they already run HR in the app).
  function requireHr(request) {
    const a = requireTeam(request);
    if (a.token.role !== 'administrator' && a.token.role !== 'coadmin') throw new HttpsError('permission-denied', 'Only the owner or a co-administrator can manage employee profiles.');
    return a;
  }
  async function userDoc(uid) { const s = await USERS.doc(uid).get(); return s.exists ? s.data() : null; }
  async function nameOf(uid) { const u = uid ? await userDoc(uid) : null; return u ? (u.name || u.email || 'A team member') : null; }
  async function departments() {
    const s = await DEPTS.get();
    return s.exists && Array.isArray(s.data().list) ? s.data().list : [];
  }
  function deptName(list, id) { const d = list.find(function (x) { return x.id === id; }); return d ? d.name : (id || ''); }

  // Who leads this person day to day: their supervisor and their
  // department's head (not themselves). Kept on staffProfiles so the rules
  // can let exactly those people read the employment record.
  function leadsOf(uid, supervisorUid, deptId, list) {
    const out = [];
    if (supervisorUid && supervisorUid !== uid) out.push(supervisorUid);
    const d = (list || []).find(function (x) { return x.id === deptId; });
    if (d && d.headUid && d.headUid !== uid && out.indexOf(d.headUid) < 0) out.push(d.headUid);
    return out;
  }

  async function addHistory(auth, uid, entries) {
    if (!entries.length) return;
    const byName = await nameOf(auth.uid);
    const atMs = Date.now();
    for (const e of entries) {
      await HISTORY.add({ uid, atMs, byUid: auth.uid, byName: byName || null, kind: e.kind, label: str(e.label, 80),
        from: e.from == null ? null : str(e.from, 120), to: e.to == null ? null : str(e.to, 120), reason: str(e.reason, 200) || null, confidential: !!e.confidential });
    }
  }

  // A supervisor must be an active team member, not the person, and not
  // someone who (directly or further up) reports to the person.
  async function checkSupervisor(uid, supUid) {
    if (!supUid) return;
    if (supUid === uid) throw new HttpsError('invalid-argument', 'Someone can\'t be their own supervisor.');
    const sup = await userDoc(supUid);
    if (!sup || sup.disabled || sup.inactive) throw new HttpsError('invalid-argument', 'Choose an active team member as supervisor.');
    let cur = sup, seen = {};
    for (let i = 0; i < 25 && cur && cur.supervisorUid; i++) {
      if (cur.supervisorUid === uid) throw new HttpsError('invalid-argument', 'That would make a loop: ' + (sup.name || sup.email) + ' already reports to this person.');
      if (seen[cur.supervisorUid]) break;
      seen[cur.supervisorUid] = 1;
      cur = await userDoc(cur.supervisorUid);
    }
  }

  // ---- Owner / co-administrator: save an employee profile ---------------------
  // Only the fields sent are changed. Each change of department, job title,
  // supervisor, status and other employment details is written to the
  // profile history with who and when.
  const saveEmployeeProfile = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireHr(request);
    const d = request.data || {};
    const uid = str(d.uid, 128);
    if (!uid) throw new HttpsError('invalid-argument', 'Missing employee.');
    const u = await userDoc(uid);
    if (!u) throw new HttpsError('not-found', 'That team member no longer exists.');
    if (u.role === 'administrator' && auth.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the owner can change the owner\'s profile.');
    const profSnap = await PROFILES.doc(uid).get(), prof = profSnap.exists ? profSnap.data() : {};
    const privSnap = await PRIVATE.doc(uid).get(), priv = privSnap.exists ? privSnap.data() : {};
    const confSnap = await CONFIDENTIAL.doc(uid).get(), conf = confSnap.exists ? confSnap.data() : {};
    const list = await departments();
    const reason = str(d.reason, 200);
    const userPatch = {}, profPatch = {}, privPatch = {}, confPatch = {}, hist = [];
    const legacyStatus = u.disabled ? 'suspended' : 'active';
    const curStatus = prof.employmentStatus || (u.inactive ? 'left' : legacyStatus);

    if (has(d, 'name')) { const n = str(d.name, 60); if (!n) throw new HttpsError('invalid-argument', 'Enter the name.'); if (n !== (u.name || '')) { userPatch.name = n; hist.push({ kind: 'name', label: 'Name', from: u.name || '', to: n }); } }
    if (has(d, 'position')) { const p = str(d.position, 60); if (p !== (u.position || '')) { userPatch.position = p || del(); hist.push({ kind: 'position', label: 'Job title', from: u.position || '', to: p }); } }
    if (has(d, 'department')) {
      const dep = str(d.department, 40);
      if (dep && !list.some(function (x) { return x.id === dep && x.active !== false; })) throw new HttpsError('invalid-argument', 'Choose one of the farm\'s departments.');
      if (dep !== (u.department || '')) { userPatch.department = dep || del(); hist.push({ kind: 'department', label: 'Department', from: deptName(list, u.department), to: deptName(list, dep) }); }
    }
    if (has(d, 'sector')) {
      const sec = str(d.sector, 20);
      if (sec && SECTORS.indexOf(sec) < 0) throw new HttpsError('invalid-argument', 'Choose a work area from the list.');
      if (sec !== (u.sector || '')) { userPatch.sector = sec || del(); hist.push({ kind: 'sector', label: 'Work area', from: SECTOR_LABEL[u.sector] || '', to: SECTOR_LABEL[sec] || '' }); }
    }
    if (has(d, 'supervisorUid')) {
      const sup = str(d.supervisorUid, 128);
      await checkSupervisor(uid, sup);
      if (sup !== (u.supervisorUid || '')) { userPatch.supervisorUid = sup || del(); hist.push({ kind: 'supervisor', label: 'Supervisor', from: await nameOf(u.supervisorUid) || '', to: await nameOf(sup) || '' }); }
    }
    if (has(d, 'workPhone')) { const p = cleanPhone(d.workPhone, 'The work phone'); if (p !== (u.workPhone || '')) { userPatch.workPhone = p || del(); hist.push({ kind: 'work-contact', label: 'Work phone', from: u.workPhone || '', to: p }); } }
    if (has(d, 'workEmail')) { const e = cleanEmail(d.workEmail, 'The work email'); if (e !== (u.workEmail || '')) { userPatch.workEmail = e || del(); hist.push({ kind: 'work-contact', label: 'Work email', from: u.workEmail || '', to: e }); } }

    if (has(d, 'startDate')) { const s = d.startDate ? isoDate(d.startDate) : ''; if (s === null) throw new HttpsError('invalid-argument', 'Enter the start date as a date.'); if (s !== (prof.startDate || '')) { profPatch.startDate = s; hist.push({ kind: 'employment', label: 'Start date', from: prof.startDate || '', to: s }); } }
    if (has(d, 'contract')) { const c = CONTRACTS.indexOf(d.contract) >= 0 ? d.contract : 'permanent'; if (c !== (prof.contract || 'permanent')) { profPatch.contract = c; hist.push({ kind: 'employment', label: 'Contract', from: prof.contract || 'permanent', to: c }); } }
    if (has(d, 'leaveDays')) {
      const n = Number(d.leaveDays);
      if (!(n >= 0 && n <= 60)) throw new HttpsError('invalid-argument', 'Annual leave must be between 0 and 60 days.');
      if (n !== (prof.leaveDays == null ? 21 : Number(prof.leaveDays))) { profPatch.leaveDays = n; hist.push({ kind: 'employment', label: 'Annual leave days', from: prof.leaveDays == null ? '21' : String(prof.leaveDays), to: String(n) }); }
    }
    let statusChange = null;
    if (has(d, 'employmentStatus')) {
      const st = String(d.employmentStatus);
      if (STATUSES.indexOf(st) < 0) throw new HttpsError('invalid-argument', 'Choose an employment status.');
      if (st !== curStatus) {
        if (uid === auth.uid) throw new HttpsError('invalid-argument', 'You can\'t change your own employment status.');
        if (u.role === 'administrator') throw new HttpsError('permission-denied', 'The owner\'s account can\'t be closed here.');
        if (CLOSED[st] || CLOSED[curStatus]) await accountsec.requireStepUp(request, (CLOSED[st] ? 'close the account of ' : 'reopen the account of ') + (u.name || u.email || 'this team member'));
        statusChange = { from: curStatus, to: st };
        profPatch.employmentStatus = st;
        hist.push({ kind: 'status', label: 'Employment status', from: STATUS_LABEL[curStatus], to: STATUS_LABEL[st], reason });
      }
    }
    if (has(d, 'endDate')) { const s = d.endDate ? isoDate(d.endDate) : ''; if (s === null) throw new HttpsError('invalid-argument', 'Enter the last working day as a date.'); if (s !== (prof.endDate || '')) { profPatch.endDate = s; hist.push({ kind: 'employment', label: 'Last working day', from: prof.endDate || '', to: s }); } }

    // Private contacts: the history says they changed, never what they are.
    const privFields = [['personalPhone', 'Personal phone', cleanPhone], ['personalEmail', 'Personal email', cleanEmail], ['emergencyName', 'Emergency contact', function (v) { return str(v, 60); }],
      ['emergencyPhone', 'Emergency contact phone', cleanPhone], ['emergencyRelation', 'Emergency contact relationship', function (v) { return str(v, 40); }]];
    const privChanged = [];
    privFields.forEach(function (f) {
      if (!has(d, f[0])) return;
      const v = f[2](d[f[0]], 'The ' + f[1].toLowerCase());
      // Older records kept the emergency contact on staffProfiles.
      const before = priv[f[0]] != null ? priv[f[0]] : (prof[f[0]] || '');
      if (v !== before) { privPatch[f[0]] = v; privChanged.push(f[1].toLowerCase()); }
    });
    if (privChanged.length) hist.push({ kind: 'private-contact', label: 'Private contact details updated', to: privChanged.join(', '), confidential: true });
    if (has(d, 'notes')) { const n = str(d.notes, 1000); const before = conf.notes != null ? conf.notes : (prof.notes || ''); if (n !== before) { confPatch.notes = n; hist.push({ kind: 'notes', label: 'HR notes updated', confidential: true }); } }

    if (!hist.length) return { ok: true, changed: 0 };

    // Employee ID (shared with payroll).
    if (!u.employeeNo) userPatch.employeeNo = await employeeNoFor(db, uid, u);
    const nextSup = has(userPatch, 'supervisorUid') ? (typeof userPatch.supervisorUid === 'string' ? userPatch.supervisorUid : '') : (u.supervisorUid || '');
    const nextDept = has(userPatch, 'department') ? (typeof userPatch.department === 'string' ? userPatch.department : '') : (u.department || '');
    profPatch.leadUids = leadsOf(uid, nextSup, nextDept, list);
    profPatch.department = deptName(list, nextDept);
    profPatch.updatedAtMs = Date.now(); profPatch.updatedBy = auth.uid;
    // Move older private fields off the employment record.
    ['emergencyName', 'emergencyPhone', 'notes'].forEach(function (k) { if (k in prof) profPatch[k] = del(); });
    if ('emergencyName' in prof && !has(privPatch, 'emergencyName') && priv.emergencyName == null) privPatch.emergencyName = prof.emergencyName;
    if ('emergencyPhone' in prof && !has(privPatch, 'emergencyPhone') && priv.emergencyPhone == null) privPatch.emergencyPhone = prof.emergencyPhone;
    if ('notes' in prof && !has(confPatch, 'notes') && conf.notes == null) confPatch.notes = prof.notes;

    // Closing or reopening the account.
    if (statusChange) {
      const closing = !!CLOSED[statusChange.to], wasClosed = !!CLOSED[statusChange.from];
      if (closing !== wasClosed) {
        try { await admin.auth().updateUser(uid, { disabled: closing }); } catch (e) { logger.error('could not change sign-in for ' + uid, e); throw new HttpsError('internal', 'The sign-in account could not be changed. Nothing was saved.'); }
        if (closing) { try { await admin.auth().revokeRefreshTokens(uid); } catch (e) { logger.warn('revoke failed', e); } }
        userPatch.disabled = closing;
      }
      userPatch.inactive = statusChange.to === 'left';
      if (statusChange.to === 'left' && !profPatch.endDate && !prof.endDate) profPatch.endDate = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
    }

    if (Object.keys(userPatch).length) await USERS.doc(uid).set(userPatch, { merge: true });
    await PROFILES.doc(uid).set(profPatch, { merge: true });
    if (Object.keys(privPatch).length) await PRIVATE.doc(uid).set(Object.assign(privPatch, { updatedAtMs: Date.now(), updatedBy: auth.uid }), { merge: true });
    if (Object.keys(confPatch).length) await CONFIDENTIAL.doc(uid).set(Object.assign(confPatch, { updatedAtMs: Date.now(), updatedBy: auth.uid }), { merge: true });
    await addHistory(auth, uid, hist);
    await audit(auth, statusChange ? 'employee-status-changed' : 'employee-profile-updated',
      (u.name || u.email || uid) + ': ' + hist.filter(function (h) { return !h.confidential; }).map(function (h) { return h.label + (h.to ? ' → ' + h.to : ''); }).concat(hist.some(function (h) { return h.confidential; }) ? ['private details updated'] : []).join('; ').slice(0, 280));
    return { ok: true, changed: hist.length, employeeNo: userPatch.employeeNo || u.employeeNo };
  });

  // ---- Anyone: their own contact details ---------------------------------------
  const updateMyContacts = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireTeam(request);
    const d = request.data || {};
    const u = await userDoc(auth.uid);
    if (!u) throw new HttpsError('not-found', 'Your team profile was not found.');
    const privSnap = await PRIVATE.doc(auth.uid).get(), priv = privSnap.exists ? privSnap.data() : {};
    const userPatch = {}, privPatch = {}, hist = [], privChanged = [];
    if (has(d, 'workPhone')) { const p = cleanPhone(d.workPhone, 'Your work phone'); if (p !== (u.workPhone || '')) { userPatch.workPhone = p || del(); hist.push({ kind: 'work-contact', label: 'Work phone', from: u.workPhone || '', to: p }); } }
    [['personalPhone', 'personal phone', cleanPhone], ['personalEmail', 'personal email', cleanEmail], ['emergencyName', 'emergency contact', function (v) { return str(v, 60); }],
      ['emergencyPhone', 'emergency contact phone', cleanPhone], ['emergencyRelation', 'emergency contact relationship', function (v) { return str(v, 40); }]].forEach(function (f) {
      if (!has(d, f[0])) return;
      const v = f[2](d[f[0]], 'The ' + f[1]);
      if (v !== (priv[f[0]] || '')) { privPatch[f[0]] = v; privChanged.push(f[1]); }
    });
    // Seen by the person and HR; values are not copied into the history.
    if (privChanged.length) hist.push({ kind: 'private-contact', label: 'Own contact details updated', to: privChanged.join(', '), confidential: false });
    if (!hist.length) return { ok: true, changed: 0 };
    if (Object.keys(userPatch).length) await USERS.doc(auth.uid).set(userPatch, { merge: true });
    if (Object.keys(privPatch).length) await PRIVATE.doc(auth.uid).set(Object.assign(privPatch, { updatedAtMs: Date.now(), updatedBy: auth.uid }), { merge: true });
    await addHistory(auth, auth.uid, hist);
    return { ok: true, changed: hist.length };
  });

  // ---- Supervisors and department heads: work area of their people -------------
  const updateOperationalInfo = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireTeam(request);
    const d = request.data || {};
    const uid = str(d.uid, 128);
    const u = uid ? await userDoc(uid) : null;
    if (!u) throw new HttpsError('not-found', 'That team member no longer exists.');
    const isHr = auth.token.role === 'administrator' || auth.token.role === 'coadmin';
    if (!isHr) {
      const list = await departments();
      if (leadsOf(uid, u.supervisorUid, u.department, list).indexOf(auth.uid) < 0) throw new HttpsError('permission-denied', 'Only their supervisor, department head or HR can change this.');
    }
    const sec = str(d.sector, 20);
    if (sec && SECTORS.indexOf(sec) < 0) throw new HttpsError('invalid-argument', 'Choose a work area from the list.');
    if (sec === (u.sector || '')) return { ok: true, changed: 0 };
    await USERS.doc(uid).set({ sector: sec || del() }, { merge: true });
    await addHistory(auth, uid, [{ kind: 'sector', label: 'Work area', from: SECTOR_LABEL[u.sector] || '', to: SECTOR_LABEL[sec] || '', reason: str(d.reason, 200) }]);
    await audit(auth, 'employee-work-area-changed', (u.name || u.email || uid) + ' → ' + (SECTOR_LABEL[sec] || 'none'));
    return { ok: true, changed: 1 };
  });

  // ---- Owner / co-administrator: departments -----------------------------------
  // The whole list is sent each time. A department with people in it can be
  // retired (hidden from new choices) but not removed.
  const saveDepartments = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireHr(request);
    const input = Array.isArray(request.data && request.data.departments) ? request.data.departments : null;
    if (!input) throw new HttpsError('invalid-argument', 'Missing the department list.');
    if (input.length > MAX_DEPARTMENTS) throw new HttpsError('invalid-argument', 'At most ' + MAX_DEPARTMENTS + ' departments.');
    const before = await departments();
    const out = [], names = {}, ids = {};
    for (const x of input) {
      const name = str(x && x.name, 40);
      if (!name) throw new HttpsError('invalid-argument', 'Every department needs a name.');
      const key = name.toLowerCase();
      if (names[key]) throw new HttpsError('invalid-argument', 'Two departments are called "' + name + '".');
      names[key] = 1;
      let id = str(x.id, 40) || slug(name);
      if (!/^[a-z0-9-]{1,40}$/.test(id)) id = slug(name);
      while (ids[id]) id = id + '-2';
      ids[id] = 1;
      const headUid = str(x.headUid, 128);
      if (headUid) { const h = await userDoc(headUid); if (!h || h.disabled || h.inactive) throw new HttpsError('invalid-argument', 'The head of ' + name + ' must be an active team member.'); }
      out.push({ id, name, headUid: headUid || null, parentId: str(x.parentId, 40) || null, active: x.active !== false });
    }
    // Parents must exist, and no department may sit under itself.
    out.forEach(function (x) {
      if (x.parentId && !ids[x.parentId]) x.parentId = null;
      let cur = x, n = 0;
      while (cur && cur.parentId && n++ < MAX_DEPARTMENTS + 1) {
        if (cur.parentId === x.id) throw new HttpsError('invalid-argument', x.name + ' can\'t be inside itself.');
        const parentId = cur.parentId;
        cur = out.find(function (y) { return y.id === parentId; });
      }
    });
    // Departments that are left out but still have people stay, retired.
    const removed = before.filter(function (b) { return !ids[b.id]; });
    for (const r of removed) {
      const m = await USERS.where('department', '==', r.id).get();
      if (m.docs.length) out.push(Object.assign({}, r, { active: false }));
    }
    await DEPTS.set({ list: out, updatedAtMs: Date.now(), updatedBy: auth.uid }, { merge: true });
    // A new department head becomes a lead of that department's people.
    const changedHeads = out.filter(function (x) { const b = before.find(function (y) { return y.id === x.id; }); return !b || (b.headUid || null) !== (x.headUid || null) || (b.name !== x.name); });
    for (const dpt of changedHeads) {
      const m = await USERS.where('department', '==', dpt.id).get();
      for (const doc of m.docs) await PROFILES.doc(doc.id).set({ leadUids: leadsOf(doc.id, doc.data().supervisorUid, dpt.id, out), department: dpt.name }, { merge: true });
    }
    const summary = out.map(function (x) { return x.name + (x.active ? '' : ' (retired)'); }).join(', ');
    await audit(auth, 'departments-changed', summary.slice(0, 280));
    return { ok: true, departments: out };
  });

  // ---- One-time tidy-up of older records -----------------------------------------
  // Earlier versions kept the emergency contact and HR notes on staffProfiles,
  // which the employee can read. This moves them to their private places,
  // turns the free-text department into a department, and gives everyone an
  // employee ID. Safe to run again: it only moves what is still there.
  const migrateStaffDirectory = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireHr(request);
    let list = await departments();
    const deptCreated = [];
    if (!list.length) list = DEFAULT_DEPARTMENTS.map(function (n) { return { id: slug(n), name: n, headUid: null, parentId: null, active: true }; });
    function deptIdFor(name) {
      const n = str(name, 40);
      if (!n) return '';
      const hit = list.find(function (x) { return x.name.toLowerCase() === n.toLowerCase(); });
      if (hit) return hit.id;
      let id = slug(n); while (list.some(function (x) { return x.id === id; })) id = id + '-2';
      list.push({ id, name: n, headUid: null, parentId: null, active: true });
      deptCreated.push(n);
      return id;
    }
    const profiles = await PROFILES.get();
    const users = await USERS.get();
    const byUid = {};
    users.docs.forEach(function (x) { byUid[x.id] = x.data(); });
    let moved = 0, linked = 0, numbered = 0;
    for (const p of profiles.docs) {
      const pd = p.data(), uid = p.id, u = byUid[uid];
      const privPatch = {}, confPatch = {}, profPatch = {}, userPatch = {};
      if ('emergencyName' in pd || 'emergencyPhone' in pd) {
        const privSnap = await PRIVATE.doc(uid).get(), priv = privSnap.exists ? privSnap.data() : {};
        if (pd.emergencyName && priv.emergencyName == null) privPatch.emergencyName = pd.emergencyName;
        if (pd.emergencyPhone && priv.emergencyPhone == null) privPatch.emergencyPhone = pd.emergencyPhone;
        profPatch.emergencyName = del(); profPatch.emergencyPhone = del();
      }
      if ('notes' in pd) {
        const confSnap = await CONFIDENTIAL.doc(uid).get(), conf = confSnap.exists ? confSnap.data() : {};
        if (pd.notes && conf.notes == null) confPatch.notes = pd.notes;
        profPatch.notes = del();
      }
      if (u && pd.department && !u.department) { userPatch.department = deptIdFor(pd.department); linked++; }
      if (Object.keys(privPatch).length) await PRIVATE.doc(uid).set(Object.assign(privPatch, { updatedAtMs: Date.now(), updatedBy: auth.uid }), { merge: true });
      if (Object.keys(confPatch).length) await CONFIDENTIAL.doc(uid).set(Object.assign(confPatch, { updatedAtMs: Date.now(), updatedBy: auth.uid }), { merge: true });
      if (Object.keys(profPatch).length) { await PROFILES.doc(uid).set(profPatch, { merge: true }); moved++; }
      if (Object.keys(userPatch).length) { await USERS.doc(uid).set(userPatch, { merge: true }); Object.assign(u, userPatch); }
    }
    for (const uid of Object.keys(byUid)) {
      if (byUid[uid].employeeNo) continue;
      const no = await employeeNoFor(db, uid, byUid[uid]);
      await USERS.doc(uid).set({ employeeNo: no }, { merge: true });
      numbered++;
    }
    await DEPTS.set({ list, updatedAtMs: Date.now(), updatedBy: auth.uid }, { merge: true });
    // Leads for everyone (supervisor + department head).
    for (const uid of Object.keys(byUid)) {
      const u = byUid[uid];
      await PROFILES.doc(uid).set({ leadUids: leadsOf(uid, u.supervisorUid, u.department, list) }, { merge: true });
    }
    await db.collection('meta').doc('staffDirectory').set({ version: 1, migratedAtMs: Date.now(), migratedBy: auth.uid }, { merge: true });
    if (moved || linked || numbered || deptCreated.length) await audit(auth, 'staff-directory-migrated', 'Private details moved for ' + moved + ', departments linked for ' + linked + ', employee IDs given to ' + numbered);
    return { ok: true, moved, linked, numbered, departmentsCreated: deptCreated };
  });

  return { triggers: { saveEmployeeProfile, updateMyContacts, updateOperationalInfo, saveDepartments, migrateStaffDirectory } };
};
module.exports.nextEmployeeNo = nextEmployeeNo;
module.exports.employeeNoFor = employeeNoFor;
module.exports.STATUSES = STATUSES;
module.exports.SECTORS = SECTORS;
module.exports.DEFAULT_DEPARTMENTS = DEFAULT_DEPARTMENTS;
