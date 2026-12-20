// Kenokip Farm — staff ID badges.
//
// issueStaffBadges (administrator / co-administrator): gives each chosen
// team member's badge their employee ID (the same KF-EMP-… number used by
// the staff directory and payroll; one is assigned if they have none yet)
// and a long random verification token, stored in staffBadges/{uid}. The app prints
// the badge with a QR code pointing at verify.html?t=<token>.
//
// verifyStaffBadge (public, no sign-in): what that QR code opens. Answers
// only whether the badge belongs to a current team member, with the name,
// role, staff number and photo already printed on the badge — never an
// email, phone or anything else. A badge stops verifying when the person's
// account is disabled or removed, or when a replacement badge is issued
// (the old token is overwritten).
const crypto = require('crypto');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const { roleLabelFor } = require('./roles');
const { employeeNoFor } = require('./staffdir');
const { checkAppCheck, enforcePages } = require('./appcheckHttp');

function requireAdminLevel(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const t = request.auth.token || {};
  if (t.role !== 'administrator' && t.role !== 'coadmin') {
    throw new HttpsError('permission-denied', 'Only the administrator or co-administrator can issue ID badges.');
  }
  return request.auth;
}

// Badges made before employee IDs existed stored a plain number.
const staffNoOf = (b) => (b && b.staffNo) || (b && b.no ? 'KF-' + String(b.no).padStart(3, '0') : '');

module.exports = function (admin, db) {
  const BADGES = db.collection('staffBadges');

  const issueStaffBadges = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const d = request.data || {};
    const uids = Array.isArray(d.uids) ? [...new Set(d.uids.map(String))].filter((u) => /^[A-Za-z0-9_-]{6,128}$/.test(u)).slice(0, 60) : [];
    const reissue = d.reissue === true;
    if (!uids.length) throw new HttpsError('invalid-argument', 'Choose at least one team member.');
    const out = [];
    for (const uid of uids) {
      const userRef = db.collection('users').doc(uid);
      const user = await userRef.get();
      if (!user.exists || user.data().disabled || user.data().inactive) continue;
      // One person, one ID: reuse the directory/payroll employee ID.
      let empNo = user.data().employeeNo;
      if (!empNo) {
        empNo = await employeeNoFor(db, uid, user.data());
        await userRef.set({ employeeNo: empNo }, { merge: true });
      }
      const res = await db.runTransaction(async (t) => {
        const ref = BADGES.doc(uid);
        const snap = await t.get(ref);
        const cur = snap.exists ? snap.data() : null;
        if (cur && cur.token && !reissue && cur.active !== false) {
          if (cur.staffNo !== empNo) t.set(ref, { staffNo: empNo }, { merge: true });
          return { uid, staffNo: empNo, token: cur.token, issuedAtMs: cur.issuedAtMs, isNew: false };
        }
        const token = crypto.randomBytes(18).toString('base64url');
        const issuedAtMs = Date.now();
        t.set(ref, { uid, staffNo: empNo, token, active: true, issuedAtMs, issuedBy: auth.uid, replaced: cur ? (cur.replaced || 0) + 1 : 0 }, { merge: true });
        return { uid, staffNo: empNo, token, issuedAtMs, isNew: true };
      });
      out.push(res);
    }
    logger.info('issueStaffBadges', { by: auth.uid, count: out.length, reissue });
    return { badges: out };
  });

  // Public page, so capped: a flood of scans can't run up many instances.
  const verifyStaffBadge = onRequest({ region: 'us-central1', cors: true, maxInstances: 5 }, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    // App Check (verify.html sends a token once a site key is set). Logged
    // always; refused only when ENFORCE_APP_CHECK_PAGES is on.
    const ac = await checkAppCheck(admin, req, 'verifyStaffBadge');
    if (ac !== 'VALID' && enforcePages()) { res.status(401).json({ valid: false, reason: 'app-check' }); return; }
    const t = String((req.query && req.query.t) || '');
    if (!/^[A-Za-z0-9_-]{20,40}$/.test(t)) { res.status(400).json({ valid: false, reason: 'unreadable' }); return; }
    try {
      const q = await BADGES.where('token', '==', t).limit(1).get();
      if (q.empty) { res.json({ valid: false, reason: 'unknown' }); return; }
      const b = q.docs[0].data();
      const u = await db.collection('users').doc(b.uid).get();
      if (!u.exists) { res.json({ valid: false, reason: 'left', staffNo: staffNoOf(b) }); return; }
      const ud = u.data();
      const base = { staffNo: staffNoOf(b), name: ud.name || 'Team member' };
      if (ud.disabled || ud.inactive || b.active === false) { res.json(Object.assign({ valid: false, reason: 'inactive' }, base)); return; }
      res.json(Object.assign({ valid: true, role: roleLabelFor(ud.role, ud.jobTitle), photoURL: ud.photoURL || null, issuedAtMs: b.issuedAtMs || null }, base));
    } catch (err) {
      logger.error('verifyStaffBadge failed', err);
      res.status(500).json({ valid: false, reason: 'error' });
    }
  });

  return { triggers: { issueStaffBadges, verifyStaffBadge } };
};
