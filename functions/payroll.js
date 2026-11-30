// Salaries & Payroll. Every write goes through these functions (Admin SDK);
// the app can never write payroll data directly (see firestore.rules). Who
// may manage payroll is the farm owner plus any role the owner allows in
// Team → Permissions (Co-Administrator and/or Financial Staff). Team members
// can read only their OWN payslips, and only if the owner turns that on.
//
// Amounts are whole Kenya shillings. Statutory deductions (PAYE, NSSF, SHIF,
// Housing Levy) are entered by the farm — never calculated here — because
// the rates change; check them with KRA / NSSF / SHA.
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');

const FREQS = ['monthly', 'weekly', 'daily'];
const METHODS = ['mpesa', 'bank', 'cash', 'other'];
const ALLOW_KEYS = ['house', 'transport', 'other'];
const DEDUCT_KEYS = ['paye', 'nssf', 'shif', 'housing', 'advance', 'other'];

function num(v, max) { const n = Math.round(Number(v) || 0); return Math.max(0, Math.min(max || 10000000, n)); }
function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 80); }
function isoDate(v) { const s = String(v || ''); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; }
function pad(n) { return (n < 10 ? '0' : '') + n; }
function iso(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
function parse(s) { const p = s.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); }

// The pay period a date falls in, for each pay frequency.
function periodFor(freq, dateIso, payDay) {
  const d = parse(dateIso);
  if (freq === 'monthly') {
    const y = d.getUTCFullYear(), m = d.getUTCMonth();
    const start = new Date(Date.UTC(y, m, 1)), end = new Date(Date.UTC(y, m + 1, 0));
    const dueDay = Math.min(payDay || end.getUTCDate(), end.getUTCDate());
    return { key: 'M' + iso(start).slice(0, 7), start: iso(start), end: iso(end), due: iso(new Date(Date.UTC(y, m, dueDay))) };
  }
  if (freq === 'weekly') {
    const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
    const start = new Date(d.getTime() - dow * 86400000), end = new Date(start.getTime() + 6 * 86400000);
    const due = new Date(start.getTime() + (payDay == null ? 5 : Math.min(6, payDay)) * 86400000); // default Saturday
    return { key: 'W' + iso(start), start: iso(start), end: iso(end), due: iso(due) };
  }
  return { key: 'D' + dateIso, start: dateIso, end: dateIso, due: dateIso };
}

function calc(p) {
  const allowances = ALLOW_KEYS.reduce(function (a, k) { return a + num(p.allowances && p.allowances[k]); }, 0);
  const overtime = Math.round(num(p.overtimeHours, 1000) * num(p.overtimeRate, 100000));
  const gross = num(p.basic) + allowances + overtime + num(p.bonus);
  const deductions = DEDUCT_KEYS.reduce(function (a, k) { return a + num(p.deductions && p.deductions[k]); }, 0);
  return { allowancesTotal: allowances, overtimePay: overtime, gross, deductionsTotal: deductions, net: Math.max(0, gross - deductions) };
}
function pick(obj, keys) { const o = {}; keys.forEach(function (k) { o[k] = num(obj && obj[k]); }); return o; }

module.exports = function (admin, db, platform) {
  const empCol = db.collection('payrollEmployees');
  const slipCol = db.collection('payslips');

  async function requirePayroll(request) {
    const a = request.auth;
    if (!a) throw new HttpsError('unauthenticated', 'Sign in first.');
    if (a.token.role === 'administrator') return a;
    const p = await db.collection('meta').doc('permissions').get();
    const list = (p.exists && Array.isArray(p.data().payrollManage)) ? p.data().payrollManage : [];
    if (a.token.role === 'coadmin' && list.indexOf('coadmin') !== -1) return a;
    if (a.token.role === 'employee' && a.token.jobTitle === 'financial' && list.indexOf('financial') !== -1) return a;
    throw new HttpsError('permission-denied', 'Only the farm owner, or someone the owner allows, can manage payroll.');
  }
  const audit = function (auth, action, detail) { return platform && platform.audit ? platform.audit(auth, action, detail) : null; };

  // Add or edit an employee's pay arrangement.
  const savePayrollEmployee = onCall({ region: 'us-central1' }, async (request) => {
    const auth = await requirePayroll(request);
    const d = request.data || {};
    const name = str(d.name, 60);
    if (!name) throw new HttpsError('invalid-argument', 'Enter the employee\'s name.');
    const freq = FREQS.indexOf(d.payFrequency) !== -1 ? d.payFrequency : 'monthly';
    const rec = {
      name, uid: str(d.uid, 64) || null, jobTitle: str(d.jobTitle, 60), department: str(d.department, 60),
      payFrequency: freq, rate: num(d.rate), payDay: d.payDay === '' || d.payDay == null ? null : num(d.payDay, 31),
      allowances: pick(d.allowances, ALLOW_KEYS), deductions: pick(d.deductions, DEDUCT_KEYS), overtimeRate: num(d.overtimeRate, 100000),
      method: METHODS.indexOf(d.method) !== -1 ? d.method : 'mpesa', payTo: str(d.payTo, 60),
      startDate: isoDate(d.startDate), active: d.active !== false, note: str(d.note, 200),
      updatedAtMs: Date.now(), updatedBy: auth.uid,
    };
    let id = str(d.id, 64);
    if (id) {
      const ex = await empCol.doc(id).get();
      if (!ex.exists) throw new HttpsError('not-found', 'That employee no longer exists.');
      await empCol.doc(id).set(rec, { merge: true });
      await audit(auth, 'payroll-employee-updated', name);
    } else {
      rec.createdAtMs = Date.now();
      const ref = await empCol.add(rec);
      id = ref.id;
      await audit(auth, 'payroll-employee-added', name + ' (' + freq + ')');
    }
    return { ok: true, id };
  });

  // Prepare (or update, while unpaid) one payslip. Totals are always worked
  // out here, never trusted from the app.
  const savePayslip = onCall({ region: 'us-central1' }, async (request) => {
    const auth = await requirePayroll(request);
    const d = request.data || {};
    const emp = await empCol.doc(str(d.employeeId, 64)).get();
    if (!emp.exists) throw new HttpsError('not-found', 'Choose an employee.');
    const e = emp.data();
    const date = isoDate(d.date) || iso(new Date());
    const per = periodFor(e.payFrequency, date, e.payDay);
    const id = emp.id + '_' + per.key;
    const ref = slipCol.doc(id);
    const ex = await ref.get();
    if (ex.exists && ex.data().status === 'paid') throw new HttpsError('failed-precondition', 'This payslip is already paid. Undo the payment first to change it.');
    if (ex.exists && ex.data().pendingPayout && Date.now() - (ex.data().pendingPayout.atMs || 0) < 15 * 60 * 1000) throw new HttpsError('failed-precondition', 'An M-Pesa payment for this payslip is on its way — wait for it to confirm.');
    const days = e.payFrequency === 'daily' ? Math.max(0, Math.min(31, Number(d.daysWorked) || 1)) : null;
    const basic = d.basic != null && d.basic !== '' ? num(d.basic) : (e.payFrequency === 'daily' ? Math.round(e.rate * (days || 1)) : e.rate);
    const parts = {
      basic, daysWorked: days, overtimeHours: Math.max(0, Math.min(1000, Number(d.overtimeHours) || 0)), overtimeRate: d.overtimeRate != null && d.overtimeRate !== '' ? num(d.overtimeRate, 100000) : (e.overtimeRate || 0),
      bonus: num(d.bonus), allowances: d.allowances ? pick(d.allowances, ALLOW_KEYS) : (e.allowances || {}),
      deductions: d.deductions ? pick(d.deductions, DEDUCT_KEYS) : (e.deductions || {}),
    };
    const totals = calc(parts);
    const prev = ex.exists ? ex.data() : {};
    const rec = Object.assign({
      employeeId: emp.id, uid: e.uid || null, name: e.name, jobTitle: e.jobTitle || '', department: e.department || '',
      payFrequency: e.payFrequency, periodKey: per.key, periodStart: per.start, periodEnd: per.end, dueDate: isoDate(d.dueDate) || per.due,
      note: str(d.note, 200), status: prev.paidAmount > 0 ? 'partial' : 'pending', paidAmount: prev.paidAmount || 0, payments: prev.payments || [],
      updatedAtMs: Date.now(), updatedBy: auth.uid,
    }, parts, totals);
    if (!ex.exists) rec.createdAtMs = Date.now();
    await ref.set(rec);
    await audit(auth, ex.exists ? 'payslip-updated' : 'payslip-prepared', e.name + ' · ' + per.start + ' to ' + per.end);
    return { ok: true, id };
  });

  // One click: unpaid payslips for this period for every active monthly and
  // weekly employee who doesn't have one yet (daily workers are recorded
  // as they work).
  const preparePayslips = onCall({ region: 'us-central1' }, async (request) => {
    const auth = await requirePayroll(request);
    const date = isoDate(request.data && request.data.date) || iso(new Date());
    const emps = await empCol.where('active', '==', true).get();
    let made = 0, skipped = 0;
    for (const doc of emps.docs) {
      const e = doc.data();
      if (e.payFrequency === 'daily') continue;
      const per = periodFor(e.payFrequency, date, e.payDay);
      const ref = slipCol.doc(doc.id + '_' + per.key);
      if ((await ref.get()).exists) { skipped++; continue; }
      const parts = { basic: e.rate || 0, daysWorked: null, overtimeHours: 0, overtimeRate: e.overtimeRate || 0, bonus: 0, allowances: e.allowances || {}, deductions: e.deductions || {} };
      await ref.set(Object.assign({
        employeeId: doc.id, uid: e.uid || null, name: e.name, jobTitle: e.jobTitle || '', department: e.department || '', payFrequency: e.payFrequency,
        periodKey: per.key, periodStart: per.start, periodEnd: per.end, dueDate: per.due, note: '', status: 'pending', paidAmount: 0, payments: [],
        createdAtMs: Date.now(), updatedAtMs: Date.now(), updatedBy: auth.uid,
      }, parts, calc(parts)));
      made++;
    }
    if (made) await audit(auth, 'payslips-prepared', made + ' payslip(s) for the period around ' + date);
    return { ok: true, made, skipped };
  });

  // Record a payment against a payslip (full or part).
  const recordSalaryPayment = onCall({ region: 'us-central1' }, async (request) => {
    const auth = await requirePayroll(request);
    const d = request.data || {};
    const ref = slipCol.doc(str(d.id, 120));
    const date = isoDate(d.date) || iso(new Date());
    let monthTotal = 0, out = null;
    await db.runTransaction(async function (tx) {
      const s = await tx.get(ref);
      if (!s.exists) throw new HttpsError('not-found', 'That payslip no longer exists.');
      const p = s.data();
      const remaining = Math.max(0, (p.net || 0) - (p.paidAmount || 0));
      if (remaining <= 0) throw new HttpsError('failed-precondition', 'This payslip is already fully paid.');
      if (p.pendingPayout && Date.now() - (p.pendingPayout.atMs || 0) < 15 * 60 * 1000) throw new HttpsError('failed-precondition', 'An M-Pesa payment for this payslip is on its way — wait for it to confirm.');
      const amount = Math.min(remaining, num(d.amount) || remaining);
      const pay = { amount, date, method: METHODS.indexOf(d.method) !== -1 ? d.method : 'mpesa', reference: str(d.reference, 40), byUid: auth.uid, atMs: Date.now() };
      const paid = (p.paidAmount || 0) + amount;
      out = { name: p.name, amount, status: paid >= p.net ? 'paid' : 'partial' };
      tx.set(ref, { payments: (p.payments || []).concat([pay]), paidAmount: paid, status: out.status, paidDate: date, method: pay.method, reference: pay.reference, updatedAtMs: Date.now() }, { merge: true });
    });
    // Total wages paid in that calendar month (for the farm's Expenses line).
    const month = date.slice(0, 7);
    const all = await slipCol.where('paidDate', '>=', month + '-01').get();
    all.forEach(function (doc) { (doc.data().payments || []).forEach(function (p) { if (String(p.date).slice(0, 7) === month) monthTotal += p.amount || 0; }); });
    await audit(auth, 'salary-paid', out.name + ' · ' + out.amount + ' (' + out.status + ')');
    return { ok: true, status: out.status, amount: out.amount, month, monthTotal };
  });

  // Undo payments (owner only) or delete an unpaid payslip.
  const undoSalaryPayment = onCall({ region: 'us-central1' }, async (request) => {
    const auth = request.auth;
    if (!auth || auth.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the farm owner can undo a salary payment.');
    const ref = slipCol.doc(str(request.data && request.data.id, 120));
    const s = await ref.get();
    if (!s.exists) throw new HttpsError('not-found', 'That payslip no longer exists.');
    const p = s.data();
    const month = String(p.paidDate || '').slice(0, 7);
    await ref.set({ payments: [], paidAmount: 0, status: 'pending', paidDate: admin.firestore.FieldValue.delete(), method: admin.firestore.FieldValue.delete(), reference: admin.firestore.FieldValue.delete(), updatedAtMs: Date.now() }, { merge: true });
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

  return { triggers: { savePayrollEmployee, savePayslip, preparePayslips, recordSalaryPayment, undoSalaryPayment, deletePayslip }, periodFor, calc };
};
