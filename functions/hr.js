// Employee features — notifications for leave requests and assigned duties.
//
// The records themselves (staffProfiles, attendance, leaveRequests, duties,
// performanceReviews) are written by the app and guarded by firestore.rules.
// These triggers only tell the right people when something needs them:
//   - a new leave request → the administrator and co-administrator
//   - a leave decision → the employee who asked
//   - a duty assigned → the person it is assigned to
//   - a duty marked done → the person who assigned it
// Each is an in-app notification (Notifications centre) plus a phone alert
// for anyone who has switched alerts on.
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const logger = require('firebase-functions/logger');
const { sendUrgentPush } = require('./push');
const { claimOnce, eventKey } = require('./once');

module.exports = function (admin, db) {
  function str(v, n) { return String(v == null ? '' : v).slice(0, n); }
  async function nameOf(uid) {
    if (!uid) return 'Someone';
    try { const u = await db.collection('users').doc(uid).get(); return u.exists ? (u.data().name || u.data().email || 'A team member') : 'A team member'; } catch (e) { return 'A team member'; }
  }
  async function notify(uids, title, body, link) {
    uids = (uids || []).filter(Boolean);
    if (!uids.length) return;
    try {
      const batch = db.batch();
      uids.forEach(function (uid) { batch.set(db.collection('notifications').doc(), { uid, title: str(title, 120), body: str(body, 300), kind: 'hr', link, atMs: Date.now(), read: false }); });
      await batch.commit();
      await sendUrgentPush(admin, db, uids, title, body, { link });
    } catch (e) { logger.error('hr notify failed', e); }
  }
  async function managers() {
    const s = await db.collection('users').where('role', 'in', ['administrator', 'coadmin']).get();
    return s.docs.filter(function (d) { return !d.data().disabled; }).map(function (d) { return d.id; });
  }
  function niceDate(iso) {
    try { return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }); } catch (e) { return iso; }
  }

  const onLeaveRequest = onDocumentWritten({ document: 'leaveRequests/{id}', region: 'us-central1' }, async (event) => {
    const before = event.data.before.exists ? event.data.before.data() : null;
    const after = event.data.after.exists ? event.data.after.data() : null;
    if (!after) return;
    if (!(await claimOnce(db, eventKey(event)))) return;
    const who = await nameOf(after.uid);
    const when = niceDate(after.start) + (after.end && after.end !== after.start ? ' – ' + niceDate(after.end) : '');
    if (!before && after.status === 'pending') {
      const to = (await managers()).filter(function (u) { return u !== after.uid; });
      await notify(to, '🗓️ Leave request: ' + who, who + ' asked for ' + (after.days || '?') + ' day(s) of ' + (after.type || 'leave') + ' leave, ' + when + '.', 'leave');
    } else if (before && before.status !== after.status && (after.status === 'approved' || after.status === 'rejected')) {
      await notify([after.uid], after.status === 'approved' ? '✅ Leave approved' : '❌ Leave not approved',
        'Your ' + (after.type || '') + ' leave, ' + when + ', was ' + after.status + (after.decisionNote ? ': ' + after.decisionNote : '.'), 'leave');
    }
  });

  const onDutyWrite = onDocumentWritten({ document: 'duties/{id}', region: 'us-central1' }, async (event) => {
    const before = event.data.before.exists ? event.data.before.data() : null;
    const after = event.data.after.exists ? event.data.after.data() : null;
    if (!after) return;
    if (!(await claimOnce(db, eventKey(event)))) return;
    if ((!before || before.assigneeUid !== after.assigneeUid) && after.assigneeUid && after.assigneeUid !== after.createdBy) {
      await notify([after.assigneeUid], '📋 New duty: ' + str(after.title, 80), (after.dueDate ? 'Due ' + niceDate(after.dueDate) + '. ' : '') + str(after.details, 200), 'duties');
    } else if (before && before.status !== 'done' && after.status === 'done' && after.createdBy && after.createdBy !== after.doneBy) {
      await notify([after.createdBy], '✔️ Duty done: ' + str(after.title, 80), (await nameOf(after.doneBy)) + ' marked it done' + (after.doneNote ? ': ' + str(after.doneNote, 200) : '.'), 'duties');
    }
  });

  return { triggers: { onLeaveRequest, onDutyWrite } };
};
