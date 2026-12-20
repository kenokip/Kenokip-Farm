// Salaries & Payroll (v2). Every write goes through these functions (Admin
// SDK); the app can never write payroll data directly (see firestore.rules).
//
// Who can do what:
//   - Farm owner (administrator): everything, including approving payslips,
//     changing payroll settings and undoing payments.
//   - Roles the owner allows in Team → Permissions (Co-Administrator and/or
//     Financial Staff): manage employees, prepare payslips, submit them for
//     approval, record payments.
//   - Every other team member: only their OWN employee record, salary
//     history, payslips and notifications (read-only).
//
// Workflow: prepare (draft) → submit → owner approves → pay (recorded, or
// sent by M-Pesa from index.js) → payslip email + in-app notification.
// A payslip is a snapshot: later salary changes never alter it.
//
// Statutory deductions (PAYE, NSSF, SHIF, Housing Levy) can be worked out
// automatically from rates stored in meta/payrollSettings. The defaults are
// the rates published for 2026; the owner can and should check and update
// them in the app (Payroll → Settings) whenever KRA / NSSF / SHA change them.
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const { sendUrgentPush } = require('./push');
const accountsec = require('./accountsec');

const FREQS = ['monthly', 'weekly', 'daily', 'hourly', 'contract'];
const METHODS = ['mpesa', 'bank', 'cash', 'other'];
const ALLOW_KEYS = ['house', 'transport', 'other'];
const DEDUCT_KEYS = ['paye', 'nssf', 'shif', 'housing', 'advance', 'other'];
const STAT_KEYS = ['paye', 'nssf', 'shif', 'housing'];
const DEFAULT_STATUTORY = {
  nssfRate: 0.06, nssfLEL: 9000, nssfUEL: 108000,
  shifRate: 0.0275, shifMin: 300,
  housingRate: 0.015,
  // PAYE bands, lowest first: w = band width (KSh a month), r = rate.
  // w 0 means "everything above". (Objects, not pairs: Firestore can't
  // store arrays inside arrays.)
  bands: [{ w: 24000, r: 0.10 }, { w: 8333, r: 0.25 }, { w: 467667, r: 0.30 }, { w: 300000, r: 0.325 }, { w: 0, r: 0.35 }],
  relief: 2400,
  asOf: '2026 rates (PAYE bands from July 2023, NSSF from Feb 2026)',
};
const FREQ_LABEL = { monthly: 'Monthly', weekly: 'Weekly', daily: 'Daily', hourly: 'Hourly', contract: 'Contract' };

function num(v, max) { const n = Math.round(Number(v) || 0); return Math.max(0, Math.min(max || 10000000, n)); }
function dec(v, max) { const n = Number(v) || 0; return Math.max(0, Math.min(max || 1000, Math.round(n * 100) / 100)); }
function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 80); }
function isoDate(v) { const s = String(v || ''); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; }
function pad(n) { return (n < 10 ? '0' : '') + n; }
function iso(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
function parse(s) { const p = s.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); }
function nairobiToday() { return iso(new Date(Date.now() + 3 * 3600 * 1000)); }

// The pay period a date falls in, for each pay arrangement.
function periodFor(freq, dateIso, payDay) {
  const d = parse(dateIso);
  if (freq === 'monthly') {
    const y = d.getUTCFullYear(), m = d.getUTCMonth();
    const start = new Date(Date.UTC(y, m, 1)), end = new Date(Date.UTC(y, m + 1, 0));
    const dueDay = Math.min(payDay || end.getUTCDate(), end.getUTCDate());
    return { key: 'M' + iso(start).slice(0, 7), start: iso(start), end: iso(end), due: iso(new Date(Date.UTC(y, m, dueDay))) };
  }
  if (freq === 'weekly' || freq === 'hourly') {
    const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
    const start = new Date(d.getTime() - dow * 86400000), end = new Date(start.getTime() + 6 * 86400000);
    const due = new Date(start.getTime() + (payDay == null ? 5 : Math.min(6, payDay)) * 86400000); // default Saturday
    return { key: (freq === 'hourly' ? 'H' : 'W') + iso(start), start: iso(start), end: iso(end), due: iso(due) };
  }
  if (freq === 'contract') return { key: 'C' + dateIso, start: dateIso, end: dateIso, due: dateIso };
  return { key: 'D' + dateIso, start: dateIso, end: dateIso, due: dateIso };
}

function bandTax(taxable, bands) {
  let left = Math.max(0, taxable), tax = 0;
  for (const b of bands) {
    const width = Number(b.w) || 0, rate = Number(b.r) || 0;
    const part = width > 0 ? Math.min(left, width) : left;
    tax += part * rate; left -= part;
    if (left <= 0) break;
  }
  return tax;
}
// Employee statutory deductions on a gross amount (monthly figures; for
// other pay periods the caller scales with `factor`).
function statutory(gross, s, factor) {
  const f = factor || 1;
  const nssf = Math.round(Math.min(gross, s.nssfUEL * f) * s.nssfRate);
  const shif = Math.round(Math.max(s.shifMin * f, gross * s.shifRate));
  const housing = Math.round(gross * s.housingRate);
  const taxable = Math.max(0, gross - nssf - shif - housing);
  const bands = (Array.isArray(s.bands) && s.bands.length ? s.bands : DEFAULT_STATUTORY.bands).map(function (b) { return { w: (Number(b.w) || 0) * f, r: Number(b.r) || 0 }; });
  const paye = Math.max(0, Math.round(bandTax(taxable, bands) - s.relief * f));
  return { paye, nssf, shif, housing, taxable };
}
const FACTOR = { monthly: 1, weekly: 12 / 52, hourly: 12 / 52, daily: 12 / 365, contract: 1 };

function calc(p) {
  const allowances = ALLOW_KEYS.reduce(function (a, k) { return a + num(p.allowances && p.allowances[k]); }, 0);
  const overtime = Math.round(dec(p.overtimeHours, 1000) * num(p.overtimeRate, 100000));
  const gross = num(p.basic) + allowances + overtime + num(p.bonus) + num(p.otherEarnings);
  const deductions = DEDUCT_KEYS.reduce(function (a, k) { return a + num(p.deductions && p.deductions[k]); }, 0);
  return { allowancesTotal: allowances, overtimePay: overtime, gross, deductionsTotal: deductions, net: Math.max(0, gross - deductions) };
}
function pick(obj, keys) { const o = {}; keys.forEach(function (k) { o[k] = num(obj && obj[k]); }); return o; }

module.exports = function (admin, db, platform) {
  const empCol = db.collection('payrollEmployees');
  const slipCol = db.collection('payslips');
  const MAIL_SECRETS = platform && platform.MAIL_SECRETS ? platform.MAIL_SECRETS : [];
  const audit = function (auth, action, detail) { return platform && platform.audit ? platform.audit(auth, action, detail) : null; };

  async function settings() {
    const s = await db.collection('meta').doc('payrollSettings').get();
    const d = s.exists ? s.data() : {};
    return {
      statutory: Object.assign({}, DEFAULT_STATUTORY, d.statutory || {}),
      requireApproval: d.requireApproval !== false,
      appreciation: d.appreciation || 'Thank you for your hard work, dedication, and contribution to the growth of Kenokip Farm.',
      appUrl: d.appUrl || 'https://kenokipfarm.netlify.app/',
    };
  }
  async function roleOf(request) {
    const a = request.auth;
    if (!a) throw new HttpsError('unauthenticated', 'Sign in first.');
    if (a.token.role === 'administrator') return { auth: a, owner: true };
    const p = await db.collection('meta').doc('permissions').get();
    const list = (p.exists && Array.isArray(p.data().payrollManage)) ? p.data().payrollManage : [];
    if (a.token.role === 'coadmin' && list.indexOf('coadmin') !== -1) return { auth: a, owner: false };
    if (a.token.role === 'employee' && a.token.jobTitle === 'financial' && list.indexOf('financial') !== -1) return { auth: a, owner: false };
    throw new HttpsError('permission-denied', 'Only the farm owner, or someone the owner allows, can manage payroll.');
  }
  async function requirePayroll(request) { return (await roleOf(request)).auth; }
  async function nameOf(uid) {
    if (!uid) return null;
    try { const u = await db.collection('users').doc(uid).get(); return u.exists ? (u.data().name || u.data().email || null) : null; } catch (e) { return null; }
  }
  // In-app notification (+ phone push if they have it switched on).
  async function notify(uid, title, body, kind) {
    if (!uid) return;
    try {
      await db.collection('notifications').add({ uid, title: str(title, 120), body: str(body, 300), kind: kind || 'payroll', link: 'mypay', atMs: Date.now(), read: false });
      await sendUrgentPush(admin, db, [uid], title, body, { link: 'mypay' });
    } catch (e) { logger.error('payroll notify failed', e); }
  }
  async function nextEmployeeNo() {
    const ref = db.collection('meta').doc('payrollCounters');
    return db.runTransaction(async function (tx) {
      const s = await tx.get(ref);
      const n = (s.exists ? (s.data().employee || 0) : 0) + 1;
      tx.set(ref, { employee: n }, { merge: true });
      return 'KF-EMP-' + String(n).padStart(3, '0');
    });
  }
  // A payroll record for someone with an account uses that account's
  // employee ID (the directory's), so one person has one ID.
  async function idFor(uid) {
    if (uid) {
      try { const u = await db.collection('users').doc(uid).get(); if (u.exists && u.data().employeeNo) return u.data().employeeNo; } catch (e) { logger.warn('employee ID lookup', e); }
      const no = await nextEmployeeNo();
      try { const u = await db.collection('users').doc(uid).get(); if (u.exists && !u.data().employeeNo) await db.collection('users').doc(uid).set({ employeeNo: no }, { merge: true }); } catch (e) { logger.warn('employee ID save', e); }
      return no;
    }
    return nextEmployeeNo();
  }
  function payslipRef(p) { return 'PS-' + String(p.periodKey || '').replace(/[^A-Za-z0-9]/g, '') + '-' + String(p.employeeNo || p.employeeId || '').replace(/[^A-Za-z0-9]/g, '').slice(-6); }
  function slipApproved(p) { return !p.approval || p.approval.state === 'approved'; }

  // Builds the money parts of a payslip from the employee record + what the
  // preparer entered. Statutory deductions are worked out here when the
  // employee is set to "automatic".
  function buildParts(e, d, stat) {
    const freq = e.payFrequency || 'monthly';
    const units = freq === 'daily' ? Math.max(0, Math.min(31, Number(d.daysWorked) || 1))
      : freq === 'hourly' ? Math.max(0, Math.min(400, Number(d.hoursWorked) || 0)) : null;
    const defaultBasic = (freq === 'daily' || freq === 'hourly') ? Math.round((e.rate || 0) * (units || 0)) : (e.rate || 0);
    const parts = {
      basic: d.basic != null && d.basic !== '' ? num(d.basic) : defaultBasic,
      daysWorked: freq === 'daily' ? units : null, hoursWorked: freq === 'hourly' ? units : null,
      overtimeHours: dec(d.overtimeHours, 1000), overtimeRate: d.overtimeRate != null && d.overtimeRate !== '' ? num(d.overtimeRate, 100000) : (e.overtimeRate || 0),
      bonus: num(d.bonus), otherEarnings: num(d.otherEarnings),
      allowances: d.allowances ? pick(d.allowances, ALLOW_KEYS) : pick(e.allowances, ALLOW_KEYS),
      deductions: d.deductions ? pick(d.deductions, DEDUCT_KEYS) : pick(e.deductions, DEDUCT_KEYS),
    };
    const auto = d.autoStatutory != null ? !!d.autoStatutory : !!e.statutory;
    if (auto) {
      const pre = calc(Object.assign({}, parts, { deductions: {} }));
      const st = statutory(pre.gross, stat, FACTOR[freq] || 1);
      STAT_KEYS.forEach(function (k) { parts.deductions[k] = st[k]; });
    }
    parts.autoStatutory = auto;
    return parts;
  }

  // ---- Employees -----------------------------------------------------------
  const savePayrollEmployee = onCall({ region: 'us-central1' }, async (request) => {
    const auth = await requirePayroll(request);
    const d = request.data || {};
    const name = str(d.name, 60);
    if (!name) throw new HttpsError('invalid-argument', 'Enter the employee\'s name.');
    const freq = FREQS.indexOf(d.payFrequency) !== -1 ? d.payFrequency : 'monthly';
    const email = str(d.email, 120).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpsError('invalid-argument', 'That email address doesn\'t look right.');
    const rec = {
      name, uid: str(d.uid, 64) || null, email: email || null, jobTitle: str(d.jobTitle, 60), department: str(d.department, 60),
      payFrequency: freq, rate: num(d.rate), payDay: d.payDay === '' || d.payDay == null ? null : num(d.payDay, 31),
      allowances: pick(d.allowances, ALLOW_KEYS), deductions: pick(d.deductions, DEDUCT_KEYS), overtimeRate: num(d.overtimeRate, 100000),
      statutory: d.statutory === true,
      method: METHODS.indexOf(d.method) !== -1 ? d.method : 'mpesa', payTo: str(d.payTo, 60),
      startDate: isoDate(d.startDate), active: d.active !== false, note: str(d.note, 200),
      updatedAtMs: Date.now(), updatedBy: auth.uid,
    };
    const effective = isoDate(d.effectiveDate) || nairobiToday();
    const reason = str(d.changeReason, 120);
    let id = str(d.id, 64), prev = null;
    if (id) {
      const ex = await empCol.doc(id).get();
      if (!ex.exists) throw new HttpsError('not-found', 'That employee no longer exists.');
      prev = ex.data();
      // Pay or payout details changing need fresh proof (step-up).
      const payNow = JSON.stringify([rec.payFrequency, rec.rate, pick(rec.allowances, ALLOW_KEYS), pick(rec.deductions, DEDUCT_KEYS), !!rec.statutory, rec.overtimeRate || 0, rec.method, rec.payTo]);
      const payBefore = JSON.stringify([prev.payFrequency, prev.rate, pick(prev.allowances, ALLOW_KEYS), pick(prev.deductions, DEDUCT_KEYS), !!prev.statutory, prev.overtimeRate || 0, prev.method, prev.payTo]);
      if (payNow !== payBefore) await accountsec.requireStepUp(request, 'change the pay or payout details of ' + name);
      if (!prev.employeeNo) rec.employeeNo = await idFor(rec.uid);
      await empCol.doc(id).set(rec, { merge: true });
    } else {
      await accountsec.requireStepUp(request, 'add ' + name + ' to payroll');
      rec.createdAtMs = Date.now();
      rec.employeeNo = await idFor(rec.uid);
      const ref = await empCol.add(rec);
      id = ref.id;
    }
    // Salary change history — every change to pay, with who and from when.
    const payKey = function (x) { return JSON.stringify([x.payFrequency, x.rate, pick(x.allowances, ALLOW_KEYS), pick(x.deductions, DEDUCT_KEYS), !!x.statutory, x.overtimeRate || 0]); };
    if (!prev || payKey(prev) !== payKey(rec)) {
      const byName = await nameOf(auth.uid);
      await empCol.doc(id).collection('salaryHistory').add({
        effectiveDate: effective, payFrequency: freq, rate: rec.rate, allowances: rec.allowances, deductions: rec.deductions, statutory: rec.statutory,
        overtimeRate: rec.overtimeRate, previousRate: prev ? (prev.rate || 0) : null, previousFrequency: prev ? prev.payFrequency : null,
        reason: reason || (prev ? 'Pay updated' : 'Starting pay'), changedBy: auth.uid, changedByName: byName, atMs: Date.now(),
      });
      if (prev && rec.uid) await notify(rec.uid, '💼 Your salary details were updated', 'Your pay is now KSh ' + rec.rate.toLocaleString('en-KE') + ' (' + FREQ_LABEL[freq].toLowerCase() + '), from ' + effective + '. See Salary & Benefits.', 'salary-change');
      await audit(auth, prev ? 'salary-changed' : 'payroll-employee-added', name + ' · KSh ' + rec.rate + ' ' + freq + ' from ' + effective);
    } else {
      await audit(auth, 'payroll-employee-updated', name);
    }
    return { ok: true, id };
  });

  // ---- Payslips ------------------------------------------------------------
  const savePayslip = onCall({ region: 'us-central1' }, async (request) => {
    const auth = await requirePayroll(request);
    const d = request.data || {};
    const emp = await empCol.doc(str(d.employeeId, 64)).get();
    if (!emp.exists) throw new HttpsError('not-found', 'Choose an employee.');
    const e = emp.data();
    const date = isoDate(d.date) || nairobiToday();
    const per = periodFor(e.payFrequency || 'monthly', date, e.payDay);
    const id = emp.id + '_' + per.key;
    const ref = slipCol.doc(id);
    const ex = await ref.get();
    const prev = ex.exists ? ex.data() : {};
    if (ex.exists && (prev.paidAmount || 0) > 0) throw new HttpsError('failed-precondition', 'This payslip already has a payment. Undo the payment first to change it.');
    if (prev.pendingPayout && Date.now() - (prev.pendingPayout.atMs || 0) < 15 * 60 * 1000) throw new HttpsError('failed-precondition', 'An M-Pesa payment for this payslip is on its way — wait for it to confirm.');
    const st = await settings();
    const parts = buildParts(e, d, st.statutory);
    const rec = Object.assign({
      employeeId: emp.id, employeeNo: e.employeeNo || null, uid: e.uid || null, name: e.name, jobTitle: e.jobTitle || '', department: e.department || '',
      payFrequency: e.payFrequency || 'monthly', periodKey: per.key, periodStart: per.start, periodEnd: per.end, dueDate: isoDate(d.dueDate) || per.due,
      note: str(d.note, 200), status: 'pending', paidAmount: 0, payments: [],
      approval: { state: st.requireApproval ? 'draft' : 'approved', preparedBy: auth.uid, preparedByName: await nameOf(auth.uid), preparedAtMs: Date.now() },
      updatedAtMs: Date.now(), updatedBy: auth.uid,
    }, parts, calc(parts));
    rec.ref = payslipRef(rec);
    if (!ex.exists) rec.createdAtMs = Date.now();
    await ref.set(rec);
    await audit(auth, ex.exists ? 'payslip-updated' : 'payslip-prepared', e.name + ' · ' + per.start + ' to ' + per.end);
    return { ok: true, id };
  });

  // Bulk: a draft payslip for this period for every active monthly and weekly
  // employee who doesn't have one yet (daily, hourly and contract work is
  // entered as it happens, since the hours/days differ each time).
  const preparePayslips = onCall({ region: 'us-central1' }, async (request) => {
    const auth = await requirePayroll(request);
    const date = isoDate(request.data && request.data.date) || nairobiToday();
    const st = await settings();
    const emps = await empCol.where('active', '==', true).get();
    const byName = await nameOf(auth.uid);
    let made = 0, skipped = 0;
    for (const doc of emps.docs) {
      const e = doc.data();
      if (e.payFrequency !== 'monthly' && e.payFrequency !== 'weekly' && e.payFrequency) continue;
      const per = periodFor(e.payFrequency || 'monthly', date, e.payDay);
      const ref = slipCol.doc(doc.id + '_' + per.key);
      if ((await ref.get()).exists) { skipped++; continue; }
      const parts = buildParts(e, {}, st.statutory);
      const rec = Object.assign({
        employeeId: doc.id, employeeNo: e.employeeNo || null, uid: e.uid || null, name: e.name, jobTitle: e.jobTitle || '', department: e.department || '', payFrequency: e.payFrequency || 'monthly',
        periodKey: per.key, periodStart: per.start, periodEnd: per.end, dueDate: per.due, note: '', status: 'pending', paidAmount: 0, payments: [],
        approval: { state: st.requireApproval ? 'draft' : 'approved', preparedBy: auth.uid, preparedByName: byName, preparedAtMs: Date.now() },
        createdAtMs: Date.now(), updatedAtMs: Date.now(), updatedBy: auth.uid,
      }, parts, calc(parts));
      rec.ref = payslipRef(rec);
      await ref.set(rec);
      made++;
    }
    if (made) await audit(auth, 'payslips-prepared', made + ' draft payslip(s) for the period around ' + date);
    return { ok: true, made, skipped };
  });

  // Preparer sends drafts to the owner for approval.
  const submitPayslips = onCall({ region: 'us-central1' }, async (request) => {
    const auth = await requirePayroll(request);
    const ids = (Array.isArray(request.data && request.data.ids) ? request.data.ids : []).slice(0, 200).map(function (x) { return str(x, 120); });
    const byName = await nameOf(auth.uid);
    let n = 0;
    for (const id of ids) {
      const ref = slipCol.doc(id), s = await ref.get();
      if (!s.exists || (s.data().approval && s.data().approval.state !== 'draft')) continue;
      await ref.set({ approval: Object.assign({}, s.data().approval, { state: 'submitted', submittedBy: auth.uid, submittedByName: byName, submittedAtMs: Date.now() }) }, { merge: true });
      n++;
    }
    if (n) {
      await audit(auth, 'payslips-submitted', n + ' payslip(s) sent for approval');
      const owners = await db.collection('users').where('role', '==', 'administrator').get();
      const uids = owners.docs.map(function (x) { return x.id; });
      for (const u of uids) {
        await db.collection('notifications').add({ uid: u, title: '🧾 Payslips waiting for your approval', body: n + ' payslip(s) from ' + (byName || 'the payroll team') + '.', kind: 'payroll-approval', link: 'payroll', atMs: Date.now(), read: false });
      }
    }
    return { ok: true, submitted: n };
  });

  // Owner approves (from draft or submitted). Employees are told a payslip
  // is ready — but nothing is marked paid until a payment is recorded.
  const approvePayslips = onCall({ region: 'us-central1' }, async (request) => {
    const r = await roleOf(request);
    if (!r.owner) throw new HttpsError('permission-denied', 'Only the farm owner can approve payslips.');
    const ids = (Array.isArray(request.data && request.data.ids) ? request.data.ids : []).slice(0, 200).map(function (x) { return str(x, 120); });
    const byName = await nameOf(r.auth.uid);
    let n = 0;
    for (const id of ids) {
      const ref = slipCol.doc(id), s = await ref.get();
      if (!s.exists) continue;
      const p = s.data();
      if (slipApproved(p)) continue;
      await ref.set({ approval: Object.assign({}, p.approval, { state: 'approved', approvedBy: r.auth.uid, approvedByName: byName, approvedAtMs: Date.now() }) }, { merge: true });
      if (p.uid) await notify(p.uid, '📄 Your new payslip is ready!', 'Your payslip for ' + periodText(p) + ' is ready. You can view or download it in Salary & Benefits.', 'payslip-ready');
      n++;
    }
    if (n) await audit(r.auth, 'payslips-approved', n + ' payslip(s) approved');
    return { ok: true, approved: n };
  });
  function periodText(p) {
    if (p.payFrequency === 'monthly') { const d = parse(p.periodStart); return d.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }); }
    return p.periodStart === p.periodEnd ? p.periodStart : p.periodStart + ' to ' + p.periodEnd;
  }

  // Payslip email after a salary is fully paid. No attachment and no public
  // link — the email points to the app, where only the employee can open it.
  async function emailPayslip(slipId, creds) {
    const ref = slipCol.doc(slipId);
    const s = await ref.get();
    if (!s.exists) return { status: 'skipped', error: 'no payslip' };
    const p = s.data();
    let to = null;
    try {
      const e = await empCol.doc(p.employeeId).get();
      to = e.exists ? (e.data().email || null) : null;
      if (!to && p.uid) { const u = await admin.auth().getUser(p.uid); to = u.email || null; }
    } catch (e) {}
    if (!to) {
      await ref.set({ emailStatus: { status: 'skipped', error: 'No email address for this employee.', atMs: Date.now() } }, { merge: true });
      return { status: 'skipped', error: 'No email address for this employee.' };
    }
    const st = await settings();
    const last = (p.payments || [])[(p.payments || []).length - 1] || {};
    const mailer = platform.mailer;
    const r = await mailer.send(creds, to, mailer.templates.payslipPaid({
      name: String(p.name || '').split(' ')[0], period: periodText(p), net: p.net || 0, date: last.date || p.paidDate || '',
      method: ({ mpesa: 'M-Pesa', bank: 'Bank transfer', cash: 'Cash', other: 'Other' })[last.method || p.method] || '', reference: last.reference || p.reference || '',
      url: st.appUrl.replace(/\/?$/, '/') + '?go=mypay', appreciation: st.appreciation,
    }), 'payslip');
    await ref.set({ emailStatus: { status: r.status, error: r.error || null, atMs: Date.now(), to: mailer.maskEmail(to) } }, { merge: true });
    return r;
  }
  // Called after a payment lands (recorded here, or confirmed by M-Pesa).
  async function onPaid(slipId, creds) {
    const s = await slipCol.doc(slipId).get();
    if (!s.exists) return;
    const p = s.data();
    if (p.uid) {
      if (p.status === 'paid') await notify(p.uid, '🎉 Your salary has been paid!', 'Hello ' + String(p.name || '').split(' ')[0] + ', your salary for ' + periodText(p) + ' (KSh ' + (p.net || 0).toLocaleString('en-KE') + ') has been paid. Thank you for growing with us! 🌱', 'salary-paid');
      else await notify(p.uid, '💵 Part of your salary has been paid', 'KSh ' + (p.paidAmount || 0).toLocaleString('en-KE') + ' of KSh ' + (p.net || 0).toLocaleString('en-KE') + ' for ' + periodText(p) + ' has been paid.', 'salary-partial');
    }
    if (p.status === 'paid') await emailPayslip(slipId, creds);
  }

  const recordSalaryPayment = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const auth = await requirePayroll(request);
    const d = request.data || {};
    const ref = slipCol.doc(str(d.id, 120));
    const date = isoDate(d.date) || nairobiToday();
    let monthTotal = 0, out = null;
    await db.runTransaction(async function (tx) {
      const s = await tx.get(ref);
      if (!s.exists) throw new HttpsError('not-found', 'That payslip no longer exists.');
      const p = s.data();
      if (!slipApproved(p)) throw new HttpsError('failed-precondition', 'This payslip has not been approved yet. The farm owner approves it first.');
      const remaining = Math.max(0, (p.net || 0) - (p.paidAmount || 0));
      if (remaining <= 0) throw new HttpsError('failed-precondition', 'This payslip is already fully paid.');
      if (p.pendingPayout && Date.now() - (p.pendingPayout.atMs || 0) < 15 * 60 * 1000) throw new HttpsError('failed-precondition', 'An M-Pesa payment for this payslip is on its way — wait for it to confirm.');
      const amount = Math.min(remaining, num(d.amount) || remaining);
      const pay = { amount, date, method: METHODS.indexOf(d.method) !== -1 ? d.method : 'mpesa', reference: str(d.reference, 40), byUid: auth.uid, atMs: Date.now(), toExpenses: d.toExpenses !== false };
      const paid = (p.paidAmount || 0) + amount;
      out = { name: p.name, amount, status: paid >= p.net ? 'paid' : 'partial' };
      tx.set(ref, { payments: (p.payments || []).concat([pay]), paidAmount: paid, status: out.status, paidDate: date, method: pay.method, reference: pay.reference, updatedAtMs: Date.now() }, { merge: true });
    });
    const month = date.slice(0, 7);
    const all = await slipCol.where('paidDate', '>=', month + '-01').get();
    all.forEach(function (doc) { (doc.data().payments || []).forEach(function (p) { if (String(p.date).slice(0, 7) === month) monthTotal += p.amount || 0; }); });
    await audit(auth, 'salary-paid', out.name + ' · ' + out.amount + ' (' + out.status + ')');
    await onPaid(ref.id, platform.mailCreds()).catch(function (e) { logger.error('onPaid failed', e); });
    return { ok: true, status: out.status, amount: out.amount, month, monthTotal };
  });

  const resendPayslipEmail = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const auth = await requirePayroll(request);
    const id = str(request.data && request.data.id, 120);
    const s = await slipCol.doc(id).get();
    if (!s.exists) throw new HttpsError('not-found', 'That payslip no longer exists.');
    if (s.data().status !== 'paid') throw new HttpsError('failed-precondition', 'Payslip emails go out once the salary is fully paid.');
    const r = await emailPayslip(id, platform.mailCreds());
    await audit(auth, 'payslip-email-resent', s.data().name + ' · ' + r.status);
    return { status: r.status, error: r.error || null };
  });

  const undoSalaryPayment = onCall({ region: 'us-central1' }, async (request) => {
    const auth = request.auth;
    if (!auth || auth.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the farm owner can undo a salary payment.');
    const ref = slipCol.doc(str(request.data && request.data.id, 120));
    const s = await ref.get();
    if (!s.exists) throw new HttpsError('not-found', 'That payslip no longer exists.');
    const p = s.data();
    const month = String(p.paidDate || '').slice(0, 7);
    await ref.set({ payments: [], paidAmount: 0, status: 'pending', paidDate: admin.firestore.FieldValue.delete(), method: admin.firestore.FieldValue.delete(), reference: admin.firestore.FieldValue.delete(), emailStatus: admin.firestore.FieldValue.delete(), updatedAtMs: Date.now() }, { merge: true });
    let monthTotal = 0;
    if (month) {
      const all = await slipCol.where('paidDate', '>=', month + '-01').get();
      all.forEach(function (doc) { (doc.data().payments || []).forEach(function (x) { if (String(x.date).slice(0, 7) === month) monthTotal += x.amount || 0; }); });
    }
    await audit(auth, 'salary-payment-undone', p.name + ' · ' + p.periodStart);
    return { ok: true, month, monthTotal };
  });
  const deletePayslip = onCall({ region: 'us-central1' }, async (request) => {
    const auth = await requirePayroll(request);
    const ref = slipCol.doc(str(request.data && request.data.id, 120));
    const s = await ref.get();
    if (!s.exists) return { ok: true };
    if ((s.data().paidAmount || 0) > 0) throw new HttpsError('failed-precondition', 'A payslip with payments can\'t be deleted. Undo the payment first.');
    if (s.data().pendingPayout) throw new HttpsError('failed-precondition', 'An M-Pesa payment was started for this payslip. Check it on the M-Pesa statement before deleting.');
    await ref.delete();
    await audit(auth, 'payslip-deleted', s.data().name + ' · ' + s.data().periodStart);
    return { ok: true };
  });

  // Owner: statutory rates, approval rule, appreciation message.
  const savePayrollSettings = onCall({ region: 'us-central1' }, async (request) => {
    const r = await roleOf(request);
    if (!r.owner) throw new HttpsError('permission-denied', 'Only the farm owner can change payroll settings.');
    await accountsec.requireStepUp(request, 'change the payroll settings');
    const d = request.data || {};
    const s = d.statutory || {};
    const pct = function (v, def) { const n = Number(v); return isFinite(n) && n >= 0 && n <= 1 ? n : def; };
    const amt = function (v, def) { const n = Number(v); return isFinite(n) && n >= 0 && n <= 100000000 ? Math.round(n) : def; };
    let bands = Array.isArray(s.bands) ? s.bands.slice(0, 8).map(function (b) { return { w: amt(b && b.w, 0), r: pct(b && b.r, 0) }; }).filter(function (b) { return b.r > 0 || b.w > 0; }) : DEFAULT_STATUTORY.bands;
    if (!bands.length) bands = DEFAULT_STATUTORY.bands;
    const statut = {
      nssfRate: pct(s.nssfRate, DEFAULT_STATUTORY.nssfRate), nssfLEL: amt(s.nssfLEL, DEFAULT_STATUTORY.nssfLEL), nssfUEL: amt(s.nssfUEL, DEFAULT_STATUTORY.nssfUEL),
      shifRate: pct(s.shifRate, DEFAULT_STATUTORY.shifRate), shifMin: amt(s.shifMin, DEFAULT_STATUTORY.shifMin), housingRate: pct(s.housingRate, DEFAULT_STATUTORY.housingRate),
      bands, relief: amt(s.relief, DEFAULT_STATUTORY.relief), asOf: str(s.asOf, 80) || 'Updated ' + nairobiToday(),
      checkedBy: r.auth.uid, checkedAtMs: Date.now(),
    };
    const email = str(d.farmEmail, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpsError('invalid-argument', 'The farm email doesn\'t look right.');
    const rec = { statutory: statut, requireApproval: d.requireApproval !== false, appreciation: str(d.appreciation, 300) || null,
      farmEmail: email || null, farmPhone: str(d.farmPhone, 40) || null, farmLocation: str(d.farmLocation, 80) || null, updatedAtMs: Date.now(), updatedBy: r.auth.uid };
    if (d.appUrl && /^https:\/\/[a-z0-9.-]+\/?$/i.test(String(d.appUrl))) rec.appUrl = String(d.appUrl);
    await db.collection('meta').doc('payrollSettings').set(rec, { merge: true });
    await audit(r.auth, 'payroll-settings-changed', 'Statutory rates / approval / message updated');
    return { ok: true };
  });

  return {
    triggers: { savePayrollEmployee, savePayslip, preparePayslips, submitPayslips, approvePayslips, recordSalaryPayment, resendPayslipEmail, undoSalaryPayment, deletePayslip, savePayrollSettings },
    helpers: { onPaid, slipApproved },
    periodFor, calc, statutory, DEFAULT_STATUTORY,
  };
};
