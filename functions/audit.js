// Server-side change log. Every write to the farm record, to income and
// expense records and to staff records is compared with what was there
// before, and one auditLog entry is written by the server saying who made
// the change and what changed. Unlike the entries the app writes itself,
// these can't be skipped by a modified or old app, and they keep a copy of
// every record that was removed or changed, so it can be put back.
//
// Read in the app: Team → Activity log (owner / co-admin only; the
// auditLog rules allow nobody to edit or delete entries).
'use strict';

const { onDocumentWrittenWithAuthContext } = require('firebase-functions/v2/firestore');
const logger = require('firebase-functions/logger');
const { claimOnce, eventKey, scheduleKey, pruneClaims } = require('./once');

const KEEP_RECORDS = 25;          // removed/changed records copied per entry
const RECORD_CHARS = 3000;        // size cap for each copied record
const IGNORE_KEYS = { version: 1, updatedAtMs: 1, lastSavedAtMs: 1 };

function isPlainObject(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function isIdList(v) { return Array.isArray(v) && v.length > 0 && v.every(function (x) { return isPlainObject(x) && typeof x.id === 'string'; }); }
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function trimRecord(r) {
  const s = JSON.stringify(r);
  return s.length <= RECORD_CHARS ? r : { id: r && r.id, truncated: s.slice(0, RECORD_CHARS) };
}

// Compares two versions of a document. Lists of records (arrays whose
// items have an id) are compared record by record; nested maps (livestock,
// crops, settings…) are followed two levels down; anything else is
// reported as a changed field.
function diffDocs(before, after) {
  const out = { lists: [], fields: [], removed: [], changed: [] };
  function walk(b, a, path, depth) {
    const keys = new Set(Object.keys(b || {}).concat(Object.keys(a || {})));
    keys.forEach(function (k) {
      if (!path.length && IGNORE_KEYS[k]) return;
      const bv = b ? b[k] : undefined, av = a ? a[k] : undefined;
      if (same(bv, av)) return;
      const p = path.concat([k]).join('.');
      if ((isIdList(bv) || isIdList(av)) && (bv === undefined || Array.isArray(bv)) && (av === undefined || Array.isArray(av))) {
        const B = {}, A = {};
        (bv || []).forEach(function (x) { B[x.id] = x; });
        (av || []).forEach(function (x) { A[x.id] = x; });
        let added = 0, removed = 0, changed = 0;
        Object.keys(A).forEach(function (id) { if (!B[id]) added++; else if (!same(A[id], B[id])) { changed++; out.changed.push({ list: p, before: B[id] }); } });
        Object.keys(B).forEach(function (id) { if (!A[id]) { removed++; out.removed.push({ list: p, record: B[id] }); } });
        if (added || removed || changed) out.lists.push({ list: p, added, removed, changed });
      } else if (depth < 2 && (isPlainObject(bv) || isPlainObject(av)) && !Array.isArray(bv) && !Array.isArray(av)) {
        walk(isPlainObject(bv) ? bv : {}, isPlainObject(av) ? av : {}, path.concat([k]), depth + 1);
      } else {
        out.fields.push(p);
      }
    });
  }
  walk(before || {}, after || {}, [], 0);
  return out;
}

function summarise(d) {
  const parts = d.lists.map(function (l) {
    const bits = [];
    if (l.added) bits.push('+' + l.added);
    if (l.changed) bits.push(l.changed + ' changed');
    if (l.removed) bits.push('−' + l.removed);
    return l.list + ' ' + bits.join(', ');
  });
  if (d.fields.length) parts.push('fields: ' + d.fields.slice(0, 8).join(', ') + (d.fields.length > 8 ? '…' : ''));
  return parts.join(' · ');
}

module.exports = function (admin, db) {
  const nameCache = {};
  async function who(event) {
    const type = event.authType || 'unknown';
    const uid = event.authId || null;
    if (type !== 'app_user' || !uid) return { uid: null, email: null, role: null, jobTitle: null, name: type === 'service_account' || type === 'system' ? 'Server' : 'Unknown (' + type + ')' };
    if (!nameCache[uid]) {
      try {
        const u = await db.collection('users').doc(uid).get();
        const d = u.exists ? u.data() : {};
        nameCache[uid] = { uid, email: d.email || null, role: d.role || null, jobTitle: d.jobTitle || null, name: d.name || d.displayName || null };
      } catch (e) { nameCache[uid] = { uid, email: null, role: null, jobTitle: null, name: null }; }
    }
    return nameCache[uid];
  }

  // While a full restore runs (restore.js), the server re-creates
  // thousands of money and HR records; the restore writes one summary
  // entry instead of one per record. Only server-made writes are skipped,
  // and only while meta/restoreStatus says a restore is running.
  async function restoreRunning(event) {
    if (event.authType === 'app_user') return false;
    try {
      const s = await db.collection('meta').doc('restoreStatus').get();
      const d = s.exists ? s.data() : {};
      return !!(d.inProgress && d.untilMs > Date.now());
    } catch (e) { return false; }
  }

  async function record(event, action, label) {
    if (action !== 'record-change' && await restoreRunning(event)) return null;
    const before = event.data && event.data.before && event.data.before.exists ? event.data.before.data() : null;
    const after = event.data && event.data.after && event.data.after.exists ? event.data.after.data() : null;
    let detail, extra = {};
    if (!before || !after) {
      // A single record was created or deleted (per-record collections).
      detail = (before ? 'deleted ' : 'created ') + label;
      if (before) extra.removed = [{ list: label, record: trimRecord(before) }];
    } else {
      const d = diffDocs(before, after);
      if (!d.lists.length && !d.fields.length) return null;   // nothing that matters changed
      detail = (label ? label + ': ' : '') + summarise(d);
      if (d.removed.length) extra.removed = d.removed.slice(0, KEEP_RECORDS).map(function (r) { return { list: r.list, record: trimRecord(r.record) }; });
      if (d.changed.length) extra.changedBefore = d.changed.slice(0, KEEP_RECORDS).map(function (r) { return { list: r.list, before: trimRecord(r.before) }; });
      if (d.removed.length > KEEP_RECORDS || d.changed.length > KEEP_RECORDS) extra.moreNotCopied = true;
    }
    const w = await who(event);
    const entry = Object.assign({
      atMs: Date.now(), uid: w.uid, email: w.email, role: w.role, jobTitle: w.jobTitle, name: w.name,
      action, detail: String(detail).slice(0, 300), source: 'server', authType: event.authType || null,
      docPath: event.document || null,
    }, extra);
    // One entry per change, even if the event is delivered twice.
    if (!(await claimOnce(db, eventKey(event)))) return null;
    try { await db.collection('auditLog').add(entry); }
    catch (e) { logger.error('audit write failed', { action, error: String(e && e.message || e) }); }
    return entry;
  }

  const opts = (document) => ({ document, region: 'us-central1' });
  const auditFarmChanges = onDocumentWrittenWithAuthContext(opts('farms/{farmId}'), (e) => record(e, 'record-change', ''));
  const auditIncomeChanges = onDocumentWrittenWithAuthContext(opts('incomes/{id}'), (e) => record(e, 'money-change', 'income ' + e.params.id));
  const auditExpenseChanges = onDocumentWrittenWithAuthContext(opts('expenses/{id}'), (e) => record(e, 'money-change', 'expense ' + e.params.id));
  const auditStaffProfileChanges = onDocumentWrittenWithAuthContext(opts('staffProfiles/{uid}'), (e) => record(e, 'hr-change', 'HR details ' + e.params.uid));
  const auditReviewChanges = onDocumentWrittenWithAuthContext(opts('performanceReviews/{id}'), (e) => record(e, 'hr-change', 'review ' + e.params.id));

  return {
    diffDocs, summarise, record,
    triggers: { auditFarmChanges, auditIncomeChanges, auditExpenseChanges, auditStaffProfileChanges, auditReviewChanges },
  };
};
