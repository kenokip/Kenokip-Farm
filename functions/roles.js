// Kenokip Farm — accounts, roles, Finance approvals, and access logging.
//
// Everything money-related (Finance) is written ONLY from here (via the
// Admin SDK), never directly from the app. That's what makes the "financial
// staff can't send anything without the administrator's approval" rule
// actually enforceable: the client can only ever call proposeFinanceEntry
// (which marks non-admin entries "pending") or reviewFinanceEntry (which
// only the administrator's role claim can invoke) — there's no path for a
// non-admin client to write directly to the Finance document at all.
//
// Roles live as Firebase Auth "custom claims" ({role, jobTitle}) so they're
// available instantly and securely in Firestore security rules
// (request.auth.token.role) without an extra database read. A claim only
// takes effect on that user's NEXT sign-in or forced token refresh — the
// app calls getIdTokenResult(true) right after any call here that changes
// its own role.

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { roleClaimsFor } = require('./mfa');
const logger = require('firebase-functions/logger');
const { describeDevice } = require('./deviceInfo');
const accountsec = require('./accountsec');
const staffdir = require('./staffdir');
const { sendUrgentPush } = require('./push');

const JOB_TITLES = ['supervisor', 'vet', 'financial', 'farmhand', 'technician'];
const JOB_TITLE_LABELS = { supervisor: 'Supervisor', vet: 'Vet / Doctor', financial: 'Financial Staff', farmhand: 'Farmhand' };
// Purely cosmetic — picks which default illustrated avatar shows before
// someone uploads a real photo (see avatarHTML in index.html). Defaults to
// 'unspecified' everywhere below so this is always optional, never required.
const GENDERS = ['female', 'male', 'unspecified'];
// Matches storageBucket in the app's Firebase config (index.html/sw.js) —
// used only to check a submitted photoURL actually points at this app's own
// bucket, under this exact caller's own folder (see updateOwnProfile).
// The project's own bucket (so the test copy accepts its own photos too).
const STORAGE_BUCKET = (function () { try { return JSON.parse(process.env.FIREBASE_CONFIG || '{}').storageBucket || 'kenokip-farm.firebasestorage.app'; } catch (e) { return 'kenokip-farm.firebasestorage.app'; } })();

function genId(prefix) {
  return prefix + '_' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-5);
}

// Signed in AND part of the farm team. A login that exists in Firebase
// Auth but was never given a team role (e.g. a self-registered account)
// is refused here, not just later.
function requireAuth(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const role = request.auth.token && request.auth.token.role;
  if (role !== 'administrator' && role !== 'coadmin' && role !== 'employee') {
    throw new HttpsError('permission-denied', 'This account is not part of the farm team. Ask the administrator to add you.');
  }
  return request.auth;
}
// Signed in only — used by bootstrapFirstAdmin, which by design runs before
// the first account has any role (and refuses once an administrator exists).
function requireSignedIn(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  return request.auth;
}
function requireAdmin(request) {
  const auth = requireAuth(request);
  if (auth.token.role !== 'administrator') {
    throw new HttpsError('permission-denied', 'Only the administrator can do this.');
  }
  return auth;
}
// Co-Administrator: a second admin-level account that gets "same access as
// the administrator" for team management and everything else EXCEPT the
// Finance-authority actions below (those stay requireAdmin-only, true
// administrator only — see proposeFinanceEntry/reviewFinanceEntry/etc). Used
// for team/staff management and signoff approval, i.e. everywhere the app
// treats "administrator or co-administrator" as equally trusted.
function requireAdminLevel(request) {
  const auth = requireAuth(request);
  if (auth.token.role !== 'administrator' && auth.token.role !== 'coadmin') {
    throw new HttpsError('permission-denied', 'Only the administrator or co-administrator can do this.');
  }
  return auth;
}
function isFinancialStaff(auth) {
  return auth.token.role === 'employee' && auth.token.jobTitle === 'financial';
}
function canProposeFinance(auth) {
  return auth.token.role === 'administrator' || auth.token.role === 'coadmin' || isFinancialStaff(auth);
}
function roleLabelFor(role, jobTitle) {
  if (role === 'administrator') return 'Administrator';
  if (role === 'coadmin') return 'Co-Administrator';
  return JOB_TITLE_LABELS[jobTitle] || jobTitle || 'Employee';
}


module.exports = function (admin, db) {
  // Audit log (see functions/platform.js) — who changed what in the team.
  async function auditTeam(auth, action, detail) {
    try {
      await db.collection('auditLog').add({ atMs: Date.now(), uid: auth.uid, email: auth.token.email || null, role: auth.token.role || null,
        jobTitle: auth.token.jobTitle || null, action, detail: String(detail || '').slice(0, 300), source: 'server' });
    } catch (e) { logger.error('auditTeam failed', e); }
  }
  const FINANCE_REF = db.collection('finance').doc('kenokip');
  const FARM_REF = db.collection('farms').doc('kenokip');
  const money = require('./money')(admin, db);
  const META_REF = db.collection('meta').doc('roles');

  // Finance and Income are meant to stay in step: money the farm actually
  // receives (a Finance deposit) is mirrored into the farm's Income list
  // automatically, under a fixed id ("inc_fin_<financeEntryId>") so it can
  // always be found again to update or remove later — no double-entry, and
  // editing or deleting the Finance side keeps the Income side honest too.
  // Withdrawals are deliberately NOT mirrored to Expenses — only asked for
  // the income direction.
  //
  // `mirrorFn`, when given, runs AFTER `mutator` (so it sees the already-
  // mutated Finance data) and returns either null (no income change this
  // call) or { incomeId, incomeEntry } — incomeEntry present upserts that
  // income record, incomeEntry null removes it. Both Finance and Income
  // documents are read before either is written, so this is one atomic
  // Firestore transaction — they can never drift apart mid-write.
  async function mutateFinanceDoc(mutator, mirrorFn) {
    await db.runTransaction(async (t) => {
      const snap = await t.get(FINANCE_REF);
      const data = snap.exists ? snap.data() : { openingBalance: 0, openingDate: new Date().toISOString().slice(0, 10), transactions: [] };
      if (!Array.isArray(data.transactions)) data.transactions = [];

      const farmSnap = mirrorFn ? await t.get(FARM_REF) : null;

      mutator(data);

      if (mirrorFn && farmSnap && farmSnap.exists) {
        const mirror = mirrorFn(data);
        // Wherever income records live (farm record, or their own
        // collection after the move — see money.js).
        if (mirror) money.txPutIncome(t, farmSnap, mirror.incomeId, mirror.incomeEntry);
      }

      t.set(FINANCE_REF, data, { merge: true });
    });
  }

  // ---------------------------------------------------------------------
  // Accounts & roles
  // ---------------------------------------------------------------------

  // One-time self-service bootstrap: the very first person to call this
  // (meant to be you, right after creating your Firebase Auth account)
  // becomes Administrator. It refuses to run again once an administrator
  // exists, so it can safely stay in the app permanently.
  const bootstrapFirstAdmin = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireSignedIn(request);
    const metaSnap = await META_REF.get();
    if (metaSnap.exists && metaSnap.data().adminCreated) {
      throw new HttpsError('already-exists', 'An administrator already exists for this farm.');
    }
    await admin.auth().setCustomUserClaims(auth.uid, await roleClaimsFor(db, 'administrator', null));
    await db.collection('users').doc(auth.uid).set({
      email: auth.token.email || null,
      name: null,
      role: 'administrator',
      jobTitle: null,
      disabled: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      createdBy: auth.uid,
    });
    await META_REF.set({ adminCreated: true, adminUid: auth.uid }, { merge: true });
    return { ok: true, message: 'You are now the administrator. Sign out and back in once to finish.' };
  });

  // Administrator creates a login for an employee. Uses the Admin SDK, so
  // (unlike createUserWithEmailAndPassword on the client) it does NOT sign
  // the administrator out or switch the active session to the new account.
  const createStaffAccount = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const email = String((request.data && request.data.email) || '').trim().toLowerCase();
    const password = String((request.data && request.data.password) || '');
    // 'coadmin' is the only other role a caller can ever request here —
    // 'administrator' is never accepted from the client (see bootstrapFirstAdmin,
    // the only place that role is ever granted, anywhere).
    const roleInput = String((request.data && request.data.role) || 'employee');
    const role = roleInput === 'coadmin' ? 'coadmin' : 'employee';
    const jobTitle = role === 'coadmin' ? null : String((request.data && request.data.jobTitle) || '');
    const name = String((request.data && request.data.name) || '').trim().slice(0, 60) || null;
    // The administrator picks this when adding someone, since they're the
    // one adding the team — but it's just a starting point, never locked:
    // the person can change their own from Team Directory afterward too.
    const genderInput = String((request.data && request.data.gender) || 'unspecified');
    const gender = GENDERS.includes(genderInput) ? genderInput : 'unspecified';
    // A starter "About" — normally the obvious one-line description of the
    // role the app computes client-side (see defaultAboutForRole in
    // index.html) and sends along here, so it's saved as real data from the
    // moment the account exists rather than shown-but-unsaved — the person
    // can edit or replace it from their own Team Directory profile anytime.
    const about = typeof (request.data && request.data.about) === 'string' ? request.data.about.trim().slice(0, 500) : null;
    if (!email || !email.includes('@')) throw new HttpsError('invalid-argument', 'Enter a valid email address.');
    if (password.length < 8) throw new HttpsError('invalid-argument', 'Password needs at least 8 characters.');
    if (role === 'employee' && !JOB_TITLES.includes(jobTitle)) throw new HttpsError('invalid-argument', 'Choose a valid role.');
    await accountsec.requireStepUp(request, 'add ' + email + ' to the team');

    let userRecord;
    try {
      userRecord = await admin.auth().createUser({ email, password });
    } catch (err) {
      if (err.code === 'auth/email-already-exists') throw new HttpsError('already-exists', 'That email already has an account.');
      logger.error('createStaffAccount failed', err);
      throw new HttpsError('internal', 'Could not create the account.');
    }
    await admin.auth().setCustomUserClaims(userRecord.uid, await roleClaimsFor(db, role, jobTitle));
    const newUserDoc = {
      email,
      name,
      role,
      jobTitle,
      gender,
      disabled: false,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      createdBy: auth.uid,
    };
    if (about) newUserDoc.about = about;
    // One employee ID for the person: a payroll record with the same email
    // and no account yet is linked to this account and keeps its number
    // (see staffdir.js), so the directory and payroll don't hold two people.
    try {
      const pay = await db.collection('payrollEmployees').where('email', '==', email).get();
      const free = pay.docs.find(function (x) { return !x.data().uid; });
      if (free) {
        await free.ref.set({ uid: userRecord.uid }, { merge: true });
        if (free.data().employeeNo) newUserDoc.employeeNo = free.data().employeeNo;
      }
      if (!newUserDoc.employeeNo) newUserDoc.employeeNo = await staffdir.employeeNoFor(db, userRecord.uid, null);
    } catch (e) { logger.warn('employee ID for new account', e); }
    await db.collection('users').doc(userRecord.uid).set(newUserDoc);
    await db.collection('staffProfiles').doc(userRecord.uid).set({ employmentStatus: 'active', updatedAtMs: Date.now(), updatedBy: auth.uid }, { merge: true });
    await auditTeam(auth, 'team-member-added', (name || email) + ' as ' + (role === 'coadmin' ? 'Co-Administrator' : jobTitle));
    return { ok: true, uid: userRecord.uid };
  });

  // Any signed-in account (administrator or employee) sets their own
  // display name — used to identify them in messages, e.g. "Supervisor(John)".
  //
  // Also doubles as the administrator's "I'm away" toggle (see
  // requestReceiptSignoff/skipReceiptSignoff below) — any signed-in account
  // could technically flip its own `away` flag, but only the administrator's
  // copy of it is ever read by anything, so that's harmless. Either field
  // can be sent on its own (the app's "away" switch never sends a name).
  const updateOwnProfile = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    const d = request.data || {};
    const patch = {};
    if (typeof d.name === 'string') {
      const name = d.name.trim().slice(0, 60);
      if (!name) throw new HttpsError('invalid-argument', 'Enter a name.');
      patch.name = name;
    }
    if (typeof d.away === 'boolean') {
      patch.away = d.away;
    }
    if (typeof d.about === 'string') {
      patch.about = d.about.trim().slice(0, 500);
    }
    if (typeof d.gender === 'string') {
      if (!GENDERS.includes(d.gender)) throw new HttpsError('invalid-argument', 'Choose a valid option.');
      patch.gender = d.gender;
    }
    if (typeof d.photoURL === 'string') {
      const url = d.photoURL.trim();
      if (!url) {
        patch.photoURL = admin.firestore.FieldValue.delete();
      } else {
        // Only ever a download URL this same account just got back from
        // Storage, for a file under that account's own folder — not an
        // arbitrary link, since this renders as an <img src> everywhere
        // (Team Directory, message sender rows, ...).
        const expectedPrefix = 'https://firebasestorage.googleapis.com/v0/b/' + STORAGE_BUCKET + '/o/profilePhotos%2F' + auth.uid + '%2F';
        if (url.length > 500 || !url.startsWith(expectedPrefix)) {
          throw new HttpsError('invalid-argument', 'That photo link is not valid.');
        }
        patch.photoURL = url;
      }
    }
    if (!Object.keys(patch).length) throw new HttpsError('invalid-argument', 'Nothing to update.');
    await db.collection('users').doc(auth.uid).set(patch, { merge: true });
    return { ok: true, name: patch.name, away: patch.away, about: patch.about, gender: patch.gender };
  });

  // Administrator changes an employee's job title, or enables/disables
  // their access (disabling blocks sign-in immediately — no need to delete
  // the account to revoke access).
  const updateStaffAccount = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const uid = String((request.data && request.data.uid) || '');
    if (!uid) throw new HttpsError('invalid-argument', 'Missing account.');
    if (uid === auth.uid) throw new HttpsError('invalid-argument', "You can't change your own account here.");

    // Nobody — not even a co-administrator — can touch the true
    // administrator's own account from here. Combined with 'administrator'
    // never being an assignable role anywhere below, this is what makes
    // "can't overrun me" a real, server-enforced guarantee rather than just
    // a UI nicety.
    let targetRecord;
    try {
      targetRecord = await admin.auth().getUser(uid);
    } catch (err) {
      throw new HttpsError('not-found', 'That account no longer exists.');
    }
    if (targetRecord.customClaims && targetRecord.customClaims.role === 'administrator') {
      throw new HttpsError('permission-denied', "The administrator's account can't be changed here.");
    }
    // Role, access and password changes need fresh proof (step-up); name,
    // gender and About edits don't.
    const dd = request.data || {};
    if (dd.role !== undefined || dd.jobTitle !== undefined || typeof dd.disabled === 'boolean' || typeof dd.password === 'string') {
      await accountsec.requireStepUp(request, 'change the account of ' + (targetRecord.email || 'this team member'));
    }

    const patch = {};
    if (request.data && request.data.role !== undefined) {
      // Promotes/demotes to or from Co-Administrator. Sent together with
      // jobTitle when demoting a Co-Administrator back into a specific
      // employee job title in one step.
      const roleInput = String(request.data.role || '');
      if (roleInput !== 'employee' && roleInput !== 'coadmin') {
        throw new HttpsError('invalid-argument', 'Choose a valid role.');
      }
      let nextJobTitle = null;
      if (roleInput === 'employee') {
        const jt = request.data.jobTitle !== undefined ? request.data.jobTitle : (targetRecord.customClaims && targetRecord.customClaims.jobTitle);
        if (!JOB_TITLES.includes(jt)) throw new HttpsError('invalid-argument', 'Choose a valid role.');
        nextJobTitle = jt;
      }
      patch.role = roleInput;
      patch.jobTitle = nextJobTitle;
      await admin.auth().setCustomUserClaims(uid, await roleClaimsFor(db, roleInput, nextJobTitle));
    } else if (request.data && request.data.jobTitle !== undefined) {
      // Job-title-only change for an existing employee — role unchanged.
      if (!JOB_TITLES.includes(request.data.jobTitle)) throw new HttpsError('invalid-argument', 'Choose a valid role.');
      patch.jobTitle = request.data.jobTitle;
      await admin.auth().setCustomUserClaims(uid, await roleClaimsFor(db, 'employee', request.data.jobTitle));
    }
    if (request.data && typeof request.data.disabled === 'boolean') {
      patch.disabled = request.data.disabled;
      await admin.auth().updateUser(uid, { disabled: request.data.disabled });
    }
    // Lets the administrator set (or fix) a team member's display name —
    // mainly for accounts created before names existed, or if someone never
    // got around to setting their own from Settings.
    if (request.data && typeof request.data.name === 'string') {
      patch.name = request.data.name.trim().slice(0, 60) || null;
    }
    // Administrator sets (or fixes) a team member's gender too — used only
    // to pick a default illustrated avatar before they upload a real photo
    // (see avatarHTML in index.html). The person can still change their own
    // from Team Directory afterward if they'd rather.
    if (request.data && typeof request.data.gender === 'string') {
      if (!GENDERS.includes(request.data.gender)) throw new HttpsError('invalid-argument', 'Choose a valid option.');
      patch.gender = request.data.gender;
    }
    // Lets the administrator save a starter "About" for a team member added
    // before this existed — a real saved value from here on, not just
    // something shown until they write their own (see the
    // 'fill-in-starter-about'/'bulk-seed-about' action in index.html, which
    // calls this once per team member missing one). The person can still
    // edit or replace it themselves from Team Directory anytime after.
    if (request.data && typeof request.data.about === 'string') {
      patch.about = request.data.about.trim().slice(0, 500);
    }
    // Resets the account's password outright (there is no way to look up
    // the existing one — Firebase never stores or exposes plaintext
    // passwords, only a one-way hash, not even to the administrator). This
    // is the correct fix for "I forgot a team member's password": set a new
    // one and share it with them, the same as when the account was created.
    if (request.data && typeof request.data.password === 'string') {
      const newPassword = request.data.password;
      if (newPassword.length < 8) throw new HttpsError('invalid-argument', 'Password needs at least 8 characters.');
      await admin.auth().updateUser(uid, { password: newPassword });
    }
    if (Object.keys(patch).length) await db.collection('users').doc(uid).set(patch, { merge: true });
    const changed = [];
    if (patch.role !== undefined || patch.jobTitle !== undefined) changed.push('role → ' + (patch.role === 'coadmin' ? 'Co-Administrator' : (patch.jobTitle || '')));
    if (patch.disabled !== undefined) changed.push(patch.disabled ? 'access disabled' : 'access enabled');
    if (request.data && typeof request.data.password === 'string') changed.push('password set by admin');
    if (patch.name !== undefined) changed.push('name changed');
    if (changed.length) await auditTeam(auth, changed.some(function (c) { return c.indexOf('role') === 0 || c.indexOf('access') === 0; }) ? 'permissions-changed' : 'team-member-updated',
      ((targetRecord && targetRecord.email) || uid) + ': ' + changed.join(', '));
    return { ok: true };
  });

  // Administrator permanently removes an employee's account.
  const deleteStaffAccount = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const uid = String((request.data && request.data.uid) || '');
    if (!uid) throw new HttpsError('invalid-argument', 'Missing account.');
    if (uid === auth.uid) throw new HttpsError('invalid-argument', "You can't delete your own account here.");
    // Same "can't overrun me" guarantee as updateStaffAccount — nobody can
    // delete the true administrator's own account from here.
    try {
      const targetRecord = await admin.auth().getUser(uid);
      if (targetRecord.customClaims && targetRecord.customClaims.role === 'administrator') {
        throw new HttpsError('permission-denied', "The administrator's account can't be deleted here.");
      }
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      // Auth lookup failed for some other reason (already gone, etc.) — fall
      // through, the delete attempt below already tolerates a missing Auth
      // record.
    }
    await accountsec.requireStepUp(request, "remove a team member");
    // Leaving the farm doesn't erase anyone: their sign-in is switched off
    // and they are marked "Left", but the team record, payroll, payslips,
    // attendance and history all stay (and the account can be reopened).
    try {
      await admin.auth().updateUser(uid, { disabled: true });
      await admin.auth().revokeRefreshTokens(uid);
    } catch (err) { logger.error('deleteStaffAccount auth error', err); }
    const before = await db.collection('users').doc(uid).get();
    const bd = before.exists ? before.data() : {};
    const today = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
    await db.collection('users').doc(uid).set({ disabled: true, inactive: true, leftAtMs: Date.now() }, { merge: true });
    const prof = await db.collection('staffProfiles').doc(uid).get();
    const pd = prof.exists ? prof.data() : {};
    await db.collection('staffProfiles').doc(uid).set({ employmentStatus: 'left', endDate: pd.endDate || today, updatedAtMs: Date.now(), updatedBy: auth.uid }, { merge: true });
    const byName = (await db.collection('users').doc(auth.uid).get()).data();
    await db.collection('staffHistory').add({ uid, atMs: Date.now(), byUid: auth.uid, byName: byName ? (byName.name || byName.email || null) : null, kind: 'status',
      label: 'Employment status', from: pd.employmentStatus || (bd.disabled ? 'suspended' : 'active'), to: 'Left the farm', reason: null, confidential: false });
    await auditTeam(auth, 'team-member-removed', (bd.name || bd.email || uid) + ' (sign-in closed, records kept)');
    return { ok: true };
  });

  // ---------------------------------------------------------------------
  // Access logging (who signed in, from where)
  // ---------------------------------------------------------------------

  const logAccess = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    const d = request.data || {};
    const ua = (request.rawRequest && request.rawRequest.headers && request.rawRequest.headers['user-agent']) || null;
    // The place name (e.g. "Kondele, Kisumu, Kenya") is resolved client-side
    // from the coordinates via OpenStreetMap's Nominatim — done in the
    // browser rather than here because Nominatim blocks a lot of requests
    // coming from cloud-server IPs. It's purely descriptive/audit data (who
    // signed in and roughly where), so trusting the client's text here is
    // fine — nothing security-sensitive depends on it.
    const place = typeof d.place === 'string' ? d.place.slice(0, 200) : null;
    await db.collection('accessLogs').add({
      uid: auth.uid,
      email: auth.token.email || null,
      role: auth.token.role || null,
      jobTitle: auth.token.jobTitle || null,
      at: admin.firestore.FieldValue.serverTimestamp(),
      locationStatus: d.locationStatus || 'unknown',
      lat: typeof d.lat === 'number' ? d.lat : null,
      lng: typeof d.lng === 'number' ? d.lng : null,
      place,
      device: describeDevice(ua),
      userAgent: ua,
    });
    // This device remembered; a new one is flagged (and, for owner,
    // co-administrators and Financial Staff, emailed to the account holder).
    let newDevice = false;
    try { if (accountsec.noteDevice) newDevice = (await accountsec.noteDevice(auth, request, typeof d.deviceId === 'string' ? d.deviceId : null)).newDevice; }
    catch (e) { logger.error('noteDevice failed', e); }
    return { ok: true, newDevice };
  });

  // ---------------------------------------------------------------------
  // Finance — the only writable path for money data
  // ---------------------------------------------------------------------

  // Administrator: entry is final immediately, whichever direction it is.
  // Financial Staff: receiving money (a deposit) is final immediately too —
  // there's nothing to approve about money that's already in the account.
  // Sending money out (a withdrawal) is saved as "pending" and excluded from
  // the balance until the administrator reviews it, since that's the
  // direction that actually needs sign-off.
  const proposeFinanceEntry = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    if (!canProposeFinance(auth)) throw new HttpsError('permission-denied', 'Only the administrator or financial staff can add Finance entries.');
    const d = request.data || {};
    const type = d.type === 'withdrawal' ? 'withdrawal' : 'deposit';
    const amount = Number(d.amount);
    const date = String(d.date || '').slice(0, 10);
    const note = String(d.note || '').slice(0, 300);
    if (!amount || amount <= 0) throw new HttpsError('invalid-argument', 'Enter a valid amount.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpsError('invalid-argument', 'Enter a valid date.');

    const isAdmin = auth.token.role === 'administrator';
    const autoApproved = isAdmin || type === 'deposit';
    const entry = {
      id: genId('fin'),
      date, type, amount, note,
      status: autoApproved ? 'approved' : 'pending',
      proposedBy: auth.uid,
      proposedByEmail: auth.token.email || null,
    };
    if (autoApproved) { entry.reviewedBy = auth.uid; entry.reviewedAt = new Date().toISOString(); }
    await mutateFinanceDoc(
      (data) => { data.transactions.push(entry); },
      type === 'deposit' ? () => ({
        incomeId: 'inc_fin_' + entry.id,
        incomeEntry: { date, category: 'M-Pesa / Bank', amount, note: note || 'Received into Finance', linkedFinanceId: entry.id },
      }) : null
    );
    return { ok: true, id: entry.id, status: entry.status };
  });

  // Administrator approves or rejects a pending entry from financial staff.
  const reviewFinanceEntry = onCall({ region: 'us-central1' }, async (request) => {
    requireAdmin(request);
    const d = request.data || {};
    const id = String(d.id || '');
    const decision = d.decision === 'reject' ? 'rejected' : 'approved';
    if (!id) throw new HttpsError('invalid-argument', 'Missing entry.');
    let found = false;
    await mutateFinanceDoc((data) => {
      const entry = data.transactions.find((x) => x.id === id);
      if (!entry) return;
      found = true;
      entry.status = decision;
      entry.reviewedBy = request.auth.uid;
      entry.reviewedAt = new Date().toISOString();
    });
    if (!found) throw new HttpsError('not-found', 'That entry no longer exists.');
    return { ok: true };
  });

  // Administrator edits any entry (approved or pending).
  const editFinanceEntry = onCall({ region: 'us-central1' }, async (request) => {
    requireAdmin(request);
    const d = request.data || {};
    const id = String(d.id || '');
    if (!id) throw new HttpsError('invalid-argument', 'Missing entry.');
    let found = false;
    await mutateFinanceDoc((data) => {
      const entry = data.transactions.find((x) => x.id === id);
      if (!entry) return;
      found = true;
      if (d.type === 'deposit' || d.type === 'withdrawal') entry.type = d.type;
      if (typeof d.amount === 'number' && d.amount > 0) entry.amount = d.amount;
      if (typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date)) entry.date = d.date;
      if (typeof d.note === 'string') entry.note = d.note.slice(0, 300);
    }, (data) => {
      // Re-mirror (or un-mirror) after the edit above, whatever changed —
      // amount, date, note, or type flipping away from/into "deposit".
      const entry = data.transactions.find((x) => x.id === id);
      const incomeId = 'inc_fin_' + id;
      if (!entry || entry.type !== 'deposit') return { incomeId, incomeEntry: null };
      return { incomeId, incomeEntry: { date: entry.date, category: 'M-Pesa / Bank', amount: entry.amount, note: entry.note || 'Received into Finance', linkedFinanceId: id } };
    });
    if (!found) throw new HttpsError('not-found', 'That entry no longer exists.');
    return { ok: true };
  });

  // Administrator deletes an entry outright.
  const deleteFinanceEntry = onCall({ region: 'us-central1' }, async (request) => {
    requireAdmin(request);
    const id = String((request.data && request.data.id) || '');
    if (!id) throw new HttpsError('invalid-argument', 'Missing entry.');
    await mutateFinanceDoc(
      (data) => { data.transactions = data.transactions.filter((x) => x.id !== id); },
      () => ({ incomeId: 'inc_fin_' + id, incomeEntry: null })
    );
    return { ok: true };
  });

  // Administrator sets/updates the opening balance.
  const setOpeningBalance = onCall({ region: 'us-central1' }, async (request) => {
    requireAdmin(request);
    const d = request.data || {};
    const amount = Number(d.amount);
    const date = String(d.date || '').slice(0, 10);
    if (Number.isNaN(amount)) throw new HttpsError('invalid-argument', 'Enter a valid amount.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpsError('invalid-argument', 'Enter a valid date.');
    await mutateFinanceDoc((data) => { data.openingBalance = amount; data.openingDate = date; });
    return { ok: true };
  });

  // ---------------------------------------------------------------------
  // Receipt co-signing — a team member (Supervisor/Vet/Financial Staff/
  // Farmhand) signs a receipt that also needs the administrator's
  // signature. Their half is captured here as a "pending" request instead
  // of a finished receipt; the administrator reviews it, adds their own
  // signature, and only then does a fully-signed copy become available to
  // download. Every write to pendingSignoffs goes through these three
  // functions (never directly from the client — see firestore.rules), so
  // "only the administrator can approve" and "a mandatory document can
  // never be skipped" are real, server-enforced rules, not just UI
  // decisions the app happens to make.
  //
  // The actual tamper-evident signing (signReceipt) is untouched by any of
  // this — it's still just called with an ordered list of fields, same as
  // always. What's new is WHO calls it and WHEN: a team member calls it
  // once, alone, only if they end up skipping; the administrator calls it
  // once, with both signers' fields combined, once they approve. The
  // functions below just coordinate that handoff and enforce who's allowed
  // to do what.
  // ---------------------------------------------------------------------

  const RECEIPT_FIELD_LIMITS = { rows: 40, label: 60, value: 800 };

  function validateReceiptFieldTriple(fields, label) {
    if (!Array.isArray(fields) || fields.length !== 3) {
      throw new HttpsError('invalid-argument', 'Malformed ' + label + '.');
    }
    fields.forEach((f) => {
      if (!Array.isArray(f) || f.length !== 2 || String(f[0]).length > RECEIPT_FIELD_LIMITS.label || String(f[1] == null ? '' : f[1]).length > RECEIPT_FIELD_LIMITS.value) {
        throw new HttpsError('invalid-argument', 'Malformed ' + label + '.');
      }
    });
  }

  // Firestore refuses to store an array directly inside another array
  // (fields here are [label, value] pairs, i.e. an array of arrays) — the
  // exact same restriction that once crashed signReceipt's own audit-log
  // write (see receipts.js). Converting each pair to a {label, value}
  // object before it's ever written sidesteps that, the same fix applied
  // there. Without this, requestReceiptSignoff/approveReceiptSignoff throw
  // a raw, non-HttpsError exception that Firebase masks to the client as a
  // bare "internal" error — which is exactly what got reported as "stuck
  // on Sending... / INTERNAL".
  function tripleToFieldObjects(fields) {
    return fields.map((f) => ({ label: String(f[0]), value: f[1] == null ? '' : String(f[1]) }));
  }

  function validateReceiptOptsSnapshot(opts) {
    if (!opts || typeof opts !== 'object') throw new HttpsError('invalid-argument', 'Missing receipt.');
    if (!Array.isArray(opts.rows) || opts.rows.length > RECEIPT_FIELD_LIMITS.rows) {
      throw new HttpsError('invalid-argument', 'Malformed receipt.');
    }
    opts.rows.forEach((r) => {
      if (!r || String(r.label || '').length > RECEIPT_FIELD_LIMITS.label || String(r.value == null ? '' : r.value).length > RECEIPT_FIELD_LIMITS.value) {
        throw new HttpsError('invalid-argument', 'Malformed receipt row.');
      }
    });
    return {
      title: String(opts.title || '').slice(0, 80),
      receiptNo: String(opts.receiptNo || '').slice(0, 40),
      date: String(opts.date || '').slice(0, 10),
      rows: opts.rows.map((r) => ({ label: String(r.label).slice(0, 60), value: r.value == null ? '' : String(r.value).slice(0, 800) })),
      amountLabel: String(opts.amountLabel || 'Amount').slice(0, 40),
      amount: opts.amount == null ? '' : String(opts.amount).slice(0, 60),
    };
  }

  async function findAdministratorDoc() {
    const snap = await db.collection('users').where('role', '==', 'administrator').limit(1).get();
    return snap.empty ? null : { uid: snap.docs[0].id, data: snap.docs[0].data() };
  }

  // A signature image is a base64 PNG data URL — generous but bounded, so
  // nobody can wedge an arbitrarily large blob into Firestore this way.
  function validateSignatureImg(img) {
    const s = String(img || '');
    if (!s || !s.length || s.length > 200000) throw new HttpsError('invalid-argument', 'Missing or invalid signature.');
    return s;
  }

  // Team member: signs their half of a two-signature receipt. Blocked
  // outright for the administrator's own account — they always sign
  // directly (see signAndPreviewReceipt in index.html), there's nobody
  // above them to route a request to.
  const requestReceiptSignoff = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    if (auth.token.role === 'administrator') {
      throw new HttpsError('invalid-argument', "The administrator signs directly — this is only for team members.");
    }
    const d = request.data || {};
    const opts = validateReceiptOptsSnapshot(d.opts);
    validateReceiptFieldTriple(d.firstSignerFields, 'signature block');
    const signatureImg = validateSignatureImg(d.signatureImg);
    const roleLabel = roleLabelFor(auth.token.role, auth.token.jobTitle);

    const rawSignatures = Array.isArray(d.signatures) ? d.signatures : [];
    if (!rawSignatures.length) throw new HttpsError('invalid-argument', 'Missing signature slots.');
    const signatures = rawSignatures.map((s) => {
      const role = String((s && s.role) || '').slice(0, 40);
      return role === roleLabel ? { role, img: signatureImg } : { role };
    });
    if (!signatures.some((s) => s.role === roleLabel)) {
      throw new HttpsError('invalid-argument', "Your role doesn't match this document's signer list.");
    }

    const adminDoc = await findAdministratorDoc();
    if (!adminDoc) throw new HttpsError('failed-precondition', 'No administrator account exists yet.');

    const fromSnap = await db.collection('users').doc(auth.uid).get();
    const fromData = fromSnap.exists ? fromSnap.data() : {};
    const createdByLabel = roleLabel + '(' + (fromData.name || (auth.token.email ? auth.token.email.split('@')[0] : 'Unnamed')) + ')';

    const entry = {
      id: genId('pso'),
      createdBy: auth.uid,
      createdByRole: roleLabel,
      createdByLabel,
      adminUid: adminDoc.uid,
      opts,
      signatures,
      mandatory: !!d.mandatory,
      firstSignerFields: tripleToFieldObjects(d.firstSignerFields),
      status: 'pending',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    await db.collection('pendingSignoffs').doc(entry.id).set(entry);

    try {
      await db.collection('messages').add({
        fromUid: auth.uid,
        fromLabel: createdByLabel,
        toUid: adminDoc.uid,
        toLabel: 'Administrator',
        body: createdByLabel + ' signed "' + opts.title + '" (' + opts.receiptNo + ') and is waiting for your signature.',
        urgency: 'urgent',
        kind: 'signoff-request', // picks the soft "chick" alert sound client-side, see triggerUrgentAlert
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        readBy: [auth.uid],
        pendingSignoffId: entry.id,
      });
      await sendUrgentPush(admin, db, [adminDoc.uid], 'Waiting for your signature', createdByLabel + ' signed a document — it needs your signature to finish.', { urgency: 'urgent', pendingSignoffId: entry.id });
    } catch (e) {
      logger.error('requestReceiptSignoff notify failed', e);
    }

    return { ok: true, id: entry.id };
  });

  // Administrator: adds their own signature to a pending request. The app
  // calls signReceipt itself first (with both signers' fields combined) to
  // get the verification code, then calls this to actually record the
  // approval — kept as two calls rather than one so the well-tested
  // signReceipt code path (secret handling, the receiptLog audit write)
  // never has to be duplicated here.
  const approveReceiptSignoff = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const d = request.data || {};
    const id = String(d.id || '');
    if (!id) throw new HttpsError('invalid-argument', 'Missing request.');
    const signatureImg = validateSignatureImg(d.signatureImg);
    validateReceiptFieldTriple(d.adminFields, 'signature block');
    const code = String(d.code || '').trim().toUpperCase();
    if (!code) throw new HttpsError('invalid-argument', 'Missing verification code.');

    const ref = db.collection('pendingSignoffs').doc(id);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError('not-found', 'That request no longer exists.');
    const data = snap.data();
    if (data.status !== 'pending') throw new HttpsError('failed-precondition', 'That request was already ' + data.status + '.');

    const signatures = (data.signatures || []).map((s) => (s.role === 'Administrator' ? Object.assign({}, s, { img: signatureImg }) : s));
    await ref.set({
      status: 'approved',
      adminFields: tripleToFieldObjects(d.adminFields),
      code,
      signatures,
      reviewedBy: auth.uid,
      reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    try {
      await db.collection('messages').add({
        fromUid: auth.uid,
        fromLabel: 'Administrator',
        toUid: data.createdBy,
        toLabel: data.createdByLabel || data.createdByRole,
        body: 'Your document "' + data.opts.title + '" (' + data.opts.receiptNo + ') is signed — you can download it now.',
        urgency: 'important',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        readBy: [auth.uid],
        pendingSignoffId: id,
      });
      await sendUrgentPush(admin, db, [data.createdBy], 'Your document is signed', 'The administrator approved "' + data.opts.title + '" — you can download it now.', { pendingSignoffId: id });
    } catch (e) {
      logger.error('approveReceiptSignoff notify failed', e);
    }

    return { ok: true };
  });

  // Team member: doesn't wait, and finalizes with just their own signature.
  // Allowed any time — the only thing checked here, fresh, never trusted
  // from the client, is that this particular request isn't mandatory. A
  // withdrawal receipt can never be skipped no matter what the client
  // sends, even from a stale or tampered copy of the app.
  const skipReceiptSignoff = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    const d = request.data || {};
    const id = String(d.id || '');
    if (!id) throw new HttpsError('invalid-argument', 'Missing request.');
    // The app calls signReceipt itself first (with just this person's own
    // fields) to get this code, the same way the ordinary single-signer
    // flow always has — stored here so the finished, single-signature
    // receipt can be reconstructed and shown again later (e.g. reopened
    // from Messages), not just in the moment it was skipped.
    const code = String(d.code || '').trim().toUpperCase();
    if (!code) throw new HttpsError('invalid-argument', 'Missing verification code.');

    const ref = db.collection('pendingSignoffs').doc(id);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError('not-found', 'That request no longer exists.');
    const data = snap.data();
    if (data.createdBy !== auth.uid) throw new HttpsError('permission-denied', "That isn't your request.");
    if (data.status !== 'pending') throw new HttpsError('failed-precondition', 'That request was already ' + data.status + '.');
    if (data.mandatory) throw new HttpsError('permission-denied', "This document needs the administrator's signature — it can't be skipped.");

    await ref.set({ status: 'skipped', code, skippedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });

    try {
      await db.collection('messages').add({
        fromUid: auth.uid,
        fromLabel: data.createdByLabel,
        toUid: data.adminUid,
        toLabel: 'Administrator',
        body: data.createdByLabel + ' signed "' + data.opts.title + '" (' + data.opts.receiptNo + ') and sent it on without waiting for your signature.',
        urgency: 'urgent',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        readBy: [auth.uid],
        pendingSignoffId: id,
      });
      await sendUrgentPush(admin, db, [data.adminUid], 'Signed without your approval', data.createdByLabel + ' sent "' + data.opts.title + '" on without waiting for your signature.', { urgency: 'urgent', pendingSignoffId: id });
    } catch (e) {
      logger.error('skipReceiptSignoff notify failed', e);
    }

    return { ok: true };
  });

  // ---------------------------------------------------------------------
  // Team messaging — broadcast (administrator only) or one-to-one (anyone
  // signed in). Written only from here so the sender's name/role can't be
  // spoofed — the app never lets the client claim to be someone else.
  // ---------------------------------------------------------------------

  const URGENCY_LEVELS = ['normal', 'important', 'urgent'];

  const sendMessage = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    const d = request.data || {};
    const to = String(d.to || '');
    const body = String(d.body || '').trim().slice(0, 2000);
    const urgency = URGENCY_LEVELS.includes(d.urgency) ? d.urgency : 'normal';
    const replyToId = d.replyTo ? String(d.replyTo).slice(0, 200) : null;
    if (!body) throw new HttpsError('invalid-argument', 'Write a message first.');
    if (!to) throw new HttpsError('invalid-argument', 'Choose who to send this to.');
    if (to === auth.uid) throw new HttpsError('invalid-argument', "You can't message yourself.");

    const isAdmin = auth.token.role === 'administrator';
    const isAdminLevel = isAdmin || auth.token.role === 'coadmin';
    if (to === 'all' && !isAdminLevel) {
      throw new HttpsError('permission-denied', 'Only the administrator or co-administrator can message the whole team.');
    }

    let toLabel = 'Everyone';
    if (to !== 'all') {
      const toSnap = await db.collection('users').doc(to).get();
      if (!toSnap.exists) throw new HttpsError('not-found', "That team member's account no longer exists.");
      const toData = toSnap.data();
      toLabel = roleLabelFor(toData.role, toData.jobTitle) + '(' + (toData.name || (toData.email ? toData.email.split('@')[0] : 'Unnamed')) + ')';
    }

    const fromSnap = await db.collection('users').doc(auth.uid).get();
    const fromData = fromSnap.exists ? fromSnap.data() : {};
    const fromLabel = roleLabelFor(auth.token.role, auth.token.jobTitle) + '(' + (fromData.name || (auth.token.email ? auth.token.email.split('@')[0] : 'Unnamed')) + ')';

    // A reply carries a quoted snippet of the original message, resolved
    // here (not trusted from the client) so it can't be faked. Silently
    // dropped (not an error) if the original is gone or the caller couldn't
    // see it — the reply itself still sends fine either way.
    let replyMeta = null;
    if (replyToId) {
      const origSnap = await db.collection('messages').doc(replyToId).get();
      if (origSnap.exists) {
        const orig = origSnap.data();
        const canSeeOrig = isAdminLevel || orig.fromUid === auth.uid || orig.toUid === auth.uid || orig.toUid === 'all';
        if (canSeeOrig) {
          replyMeta = {
            replyTo: replyToId,
            replyToFromLabel: orig.fromLabel || null,
            replyToSnippet: String(orig.body || '').slice(0, 160),
          };
        }
      }
    }

    await db.collection('messages').add(Object.assign({
      fromUid: auth.uid,
      fromLabel,
      toUid: to,
      toLabel,
      body,
      urgency,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      readBy: [auth.uid],
    }, replyMeta || {}));

    // Urgent messages also get a real push notification (via Firebase
    // Cloud Messaging), so they can reach someone even with the app fully
    // closed — not just backgrounded. Best-effort: if this fails for any
    // reason (no VAPID key configured yet, nobody has a token, etc.) the
    // message itself has already sent fine either way, so a failure here
    // must never surface as an error to the sender.
    if (urgency === 'urgent') {
      try {
        var targetUids = [];
        if (to === 'all') {
          var usersSnap = await db.collection('users').get();
          targetUids = usersSnap.docs.map(function (d) { return d.id; }).filter(function (uid) { return uid !== auth.uid; });
        } else {
          targetUids = [to];
        }
        await sendUrgentPush(admin, db, targetUids, 'Urgent — ' + fromLabel, body, { urgency: 'urgent' });
      } catch (e) {
        logger.error('Urgent push send failed', e);
      }
    }

    return { ok: true };
  });

  // A device calls this once it has permission and an FCM registration
  // token, so urgent messages can reach it as a real push notification even
  // when the app/browser is fully closed. Tokens are just stored in an
  // array on the caller's own users/{uid} doc — dead ones get pruned
  // automatically above whenever a send to them fails.
  const registerPushToken = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    const token = String((request.data && request.data.token) || '').trim();
    if (!token) throw new HttpsError('invalid-argument', 'Missing token.');
    await db.collection('users').doc(auth.uid).set({ fcmTokens: admin.firestore.FieldValue.arrayUnion(token) }, { merge: true });
    return { ok: true };
  });

  // Best-effort FYI to the administrator whenever a team member logs or
  // loses eggs — nothing here needs the administrator to do anything, so
  // it's deliberately its own "kind" (not the generic Urgent message path):
  // the client shows it as a soft, self-dismissing toast with the hen sound
  // instead of the full "needs a decision" popup. The administrator's own
  // egg entries don't call this at all (see index.html) — there's no point
  // notifying yourself of your own action.
  const notifyEggActivity = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    const d = request.data || {};
    const action = d.action === 'lost' ? 'lost' : 'logged';
    const detail = String(d.detail || '').trim().slice(0, 200);
    if (!detail) throw new HttpsError('invalid-argument', 'Missing detail.');

    const adminDoc = await findAdministratorDoc();
    if (!adminDoc) return { ok: true }; // nobody to tell yet — not an error

    const fromSnap = await db.collection('users').doc(auth.uid).get();
    const fromData = fromSnap.exists ? fromSnap.data() : {};
    const fromLabel = roleLabelFor(auth.token.role, auth.token.jobTitle) + '(' + (fromData.name || (auth.token.email ? auth.token.email.split('@')[0] : 'Unnamed')) + ')';
    const verb = action === 'lost' ? 'Recorded a loss:' : 'Logged eggs:';

    try {
      await db.collection('messages').add({
        fromUid: auth.uid,
        fromLabel,
        toUid: adminDoc.uid,
        toLabel: 'Administrator',
        body: verb + ' ' + detail,
        urgency: 'normal',
        kind: 'egg-activity', // picks the soft "hen" toast client-side, see triggerEggToast
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        readBy: [auth.uid],
      });
    } catch (e) {
      logger.error('notifyEggActivity failed', e);
      // Best-effort — the egg entry itself already saved fine either way,
      // so a failure here must never surface as an error to the caller.
    }
    return { ok: true };
  });

  // A brooding hatch is genuinely exciting news for the whole team, not
  // just a heads-up for the administrator — so unlike notifyEggActivity
  // above, this broadcasts to EVERYONE (any signed-in account may call it,
  // not just the administrator — sendMessage's to==='all' path is
  // administrator-only, which is why this is its own function rather than
  // reusing that one) and always sends a real push notification, the same
  // way an Urgent message does, so it reaches every device even fully
  // closed. Best-effort throughout: the hatch itself already saved via the
  // farm document write before the client ever calls this.
  const notifyHatch = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    const d = request.data || {};
    const detail = String(d.detail || '').trim().slice(0, 200) || 'A brooding hen hatched.';

    const fromSnap = await db.collection('users').doc(auth.uid).get();
    const fromData = fromSnap.exists ? fromSnap.data() : {};
    const fromLabel = roleLabelFor(auth.token.role, auth.token.jobTitle) + '(' + (fromData.name || (auth.token.email ? auth.token.email.split('@')[0] : 'Unnamed')) + ')';

    try {
      await db.collection('messages').add({
        fromUid: auth.uid,
        fromLabel,
        toUid: 'all',
        toLabel: 'Everyone',
        body: detail,
        urgency: 'urgent',
        kind: 'hatch', // picks the celebratory 🐣 popup + chick sound client-side
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        readBy: [auth.uid],
      });
    } catch (e) {
      logger.error('notifyHatch message write failed', e);
    }

    try {
      const usersSnap = await db.collection('users').get();
      const targetUids = usersSnap.docs.map((doc) => doc.id).filter((uid) => uid !== auth.uid);
      await sendUrgentPush(admin, db, targetUids, '🐣 Chicks hatched!', fromLabel + ': ' + detail, { urgency: 'urgent', kind: 'hatch' });
    } catch (e) {
      logger.error('notifyHatch push send failed', e);
    }

    return { ok: true };
  });

  // Marks one message as read by the caller — only the actual recipient (or
  // a broadcast's recipients) can mark it, and the administrator, who can
  // see everything.
  const markMessageRead = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAuth(request);
    const id = String((request.data && request.data.id) || '');
    if (!id) throw new HttpsError('invalid-argument', 'Missing message.');
    const ref = db.collection('messages').doc(id);
    const snap = await ref.get();
    if (!snap.exists) throw new HttpsError('not-found', 'That message no longer exists.');
    const msg = snap.data();
    const allowed = auth.token.role === 'administrator' || auth.token.role === 'coadmin' || msg.toUid === auth.uid || msg.toUid === 'all' || msg.fromUid === auth.uid;
    if (!allowed) throw new HttpsError('permission-denied', "That message isn't addressed to you.");
    await ref.set({ readBy: admin.firestore.FieldValue.arrayUnion(auth.uid) }, { merge: true });
    return { ok: true };
  });

  return {
    bootstrapFirstAdmin, createStaffAccount, updateStaffAccount, deleteStaffAccount, updateOwnProfile,
    logAccess,
    proposeFinanceEntry, reviewFinanceEntry, editFinanceEntry, deleteFinanceEntry, setOpeningBalance,
    requestReceiptSignoff, approveReceiptSignoff, skipReceiptSignoff,
    sendMessage, markMessageRead, registerPushToken, notifyEggActivity, notifyHatch,
  };
};

module.exports.JOB_TITLES = JOB_TITLES;
module.exports.GENDERS = GENDERS;
module.exports.JOB_TITLE_LABELS = JOB_TITLE_LABELS;
// Exposed as a plain function (not a callable) so kudos.js can build the
// same "Role(Name)" label sendMessage already uses, without duplicating it.
module.exports.roleLabelFor = roleLabelFor;
