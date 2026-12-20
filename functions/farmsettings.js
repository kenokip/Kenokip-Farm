// Farm Settings (stage 4): farm profile & branding, team security, and
// backups / archives. Everything here is owner-only to change.
//
// - meta/farmProfile          public: name, tagline, contacts, logo
// - meta/farmProfilePrivate   team:   KRA PIN, business registration
// - meta/securitySettings     team:   auto sign-out times, who may delete
// - meta/backupSettings       admin:  weekly backup on/off, email copy
// - Storage backups/…, archives/… (no browser can read Storage there —
//   storage.rules deny everything outside profile photos/attachments)
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { claimOnce, scheduleKey } = require('./once');
const logger = require('firebase-functions/logger');
const zlib = require('zlib');
const crypto = require('crypto');
const accountsec = require('./accountsec');

const DELETE_WHO = ['owner', 'admins', 'supervisors', 'everyone'];
function str(v, max) { return String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max || 120); }
function nairobiISO(d) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Nairobi' }).format(d || new Date()); }
function clampInt(v, lo, hi, def) { const n = Math.round(Number(v)); return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : def; }
function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 120; }

module.exports = function (admin, db, platform) {
  const { audit, mailer, mailCreds, MAIL_SECRETS, requireOwner } = platform;
  const bucket = function () { return admin.storage().bucket(); };

  // ---- Farm profile ----------------------------------------------------------------
  const saveFarmProfile = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireOwner(request);
    const d = request.data || {};
    const name = str(d.name, 60);
    if (name.length < 2) throw new HttpsError('invalid-argument', 'Enter the farm name.');
    const email = str(d.email, 120);
    if (email && !validEmail(email)) throw new HttpsError('invalid-argument', 'That email address doesn\'t look right.');
    const website = str(d.website, 200);
    if (website && !/^https:\/\/[^\s]+$/i.test(website)) throw new HttpsError('invalid-argument', 'The website must start with https://');
    let logo = d.logo === null ? null : undefined;
    if (typeof d.logo === 'string' && d.logo) {
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(d.logo) || d.logo.length > 280000) throw new HttpsError('invalid-argument', 'The logo must be a PNG or JPG smaller than 200 KB.');
      logo = d.logo;
    }
    const pub = { name, tagline: str(d.tagline, 80), ownerName: str(d.ownerName, 80), location: str(d.location, 120), county: str(d.county, 60),
      phone: str(d.phone, 40), whatsapp: str(d.whatsapp, 40), email: email || null, website: website || null, updatedAtMs: Date.now(), updatedBy: auth.uid };
    if (logo !== undefined) pub.logo = logo;
    await db.collection('meta').doc('farmProfile').set(pub, { merge: true });
    await db.collection('meta').doc('farmProfilePrivate').set({ kraPin: str(d.kraPin, 20).toUpperCase() || null, businessReg: str(d.businessReg, 40) || null, updatedAtMs: Date.now() }, { merge: true });
    await audit(auth, 'farm-profile-updated', name + (logo === null ? ' · logo removed' : logo ? ' · new logo' : ''));
    return { ok: true };
  });

  // ---- Team security ---------------------------------------------------------------
  const saveSecuritySettings = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireOwner(request);
    await accountsec.requireStepUp(request, 'change the team security settings');
    const d = request.data || {};
    const rec = {
      sessionMinutesAdmin: clampInt(d.sessionMinutesAdmin, 5, 120, 10),
      sessionMinutesOther: clampInt(d.sessionMinutesOther, 5, 720, 15),
      deleteWho: DELETE_WHO.indexOf(d.deleteWho) !== -1 ? d.deleteWho : 'everyone',
      updatedAtMs: Date.now(), updatedBy: auth.uid,
    };
    await db.collection('meta').doc('securitySettings').set(rec, { merge: true });
    await audit(auth, 'security-settings', 'Sign-out: admins/finance ' + rec.sessionMinutesAdmin + ' min, others ' + rec.sessionMinutesOther + ' min · delete records: ' + rec.deleteWho);
    return { ok: true };
  });
  // Signs a team member out of every device (e.g. a lost phone, or someone
  // who has left). Revokes their refresh tokens and tells open apps to
  // sign out straight away.
  const forceSignOut = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireOwner(request);
    await accountsec.requireStepUp(request, 'sign a team member out everywhere');
    const uid = str(request.data && request.data.uid, 128);
    if (!uid || uid === auth.uid) throw new HttpsError('invalid-argument', 'Choose another team member.');
    const u = await db.collection('users').doc(uid).get();
    if (!u.exists) throw new HttpsError('not-found', 'That team member no longer exists.');
    await admin.auth().revokeRefreshTokens(uid);
    await db.collection('users').doc(uid).set({ forceSignOutAtMs: Date.now() }, { merge: true });
    await audit(auth, 'force-sign-out', (u.data().name || u.data().email || uid) + ' signed out of all devices');
    return { ok: true };
  });

  // ---- Backups ------------------------------------------------------------------------
  // Everything in the database goes in, except what is listed in
  // BACKUP_SKIP below (with the reason). New collections are picked up
  // automatically, so a new feature can't be left out of the backup by
  // mistake. Nothing is silently dropped: each collection's count and any
  // error are written into the backup and its file details, the app shows a
  // warning on an incomplete backup, and the audit log records it.
  const BACKUP_SKIP = {
    eventClaims: '"already handled" markers for background jobs (once.js) — kept a week, meaningless after a restore',
    security: 'passwords, PIN hashes and authenticator secrets — never copied into a file that may be emailed',
    privateProfiles: 'dates of birth — only readable behind the Birthday PIN',
    sensorDevices: 'sensor box key hashes — re-pair the boxes after a restore',
    sensorLatest: 'live sensor readings — refilled by the boxes within minutes',
    sensorDays: 'raw sensor history — large, and not needed to run the farm',
    rateLimits: 'temporary anti-spam counters',
    farmsPublic: 'rebuilt automatically from the farm record',
    appUpdateFor: 'temporary "please refresh" signals',
    backupIndex: 'the list of backup files and their fingerprints — it describes the backups, so it is kept beside them, not inside them',
    signInFailures: 'temporary counters of wrong passwords reported by the app',
  };
  // Server-only record per backup file: its SHA-256 fingerprint and counts.
  // Restore compares the file against this before using it, so a file that
  // was changed or damaged in storage is refused (see restore.js).
  const INDEX = db.collection('backupIndex');
  function indexId(name) { return String(name).replace(/^backups\//, ''); }
  const STATUS_REF = db.collection('meta').doc('backupStatus');
  const KEEP_DEFAULT = 26, KEEP_MIN = 8, KEEP_MAX = 200, KEEP_VERIFIED_ALWAYS = 3;
  async function notifyAdmins(subject, title, body, kind) {
    try {
      const owners = await db.collection('users').where('role', '==', 'administrator').get();
      for (const o of owners.docs) {
        const to = o.data().email; if (!to) continue;
        await mailer.send(mailCreds(), to, mailer.templates.notification({ subject, title, body }), kind).catch(function (e) { logger.error('backup email failed', e); });
      }
    } catch (e) { logger.error('backup: could not email administrators', e); }
  }
  // Sub-collections worth keeping, by parent collection.
  const BACKUP_SUBS = { payrollEmployees: ['salaryHistory'] };
  const PAGE = 500;
  async function readAll(ref) {
    const docs = [];
    let last = null;
    for (;;) {
      let q = ref.orderBy('__name__').limit(PAGE); // document id order
      if (last) q = q.startAfter(last);
      const s = await q.get();
      s.docs.forEach(function (x) { docs.push(x); });
      if (s.size < PAGE) return docs;
      last = s.docs[s.docs.length - 1];
    }
  }
  async function makeBackup(reason, byUid) {
    const startedAtMs = Date.now();
    // Marks the attempt, so one that is cut off (timeout, crash) shows up in
    // the morning health check instead of disappearing without a trace.
    await STATUS_REF.set({ appBackupAttempt: { reason, startedAtMs, finishedAtMs: null } }, { merge: true }).catch(function (e) { logger.error('backup: could not mark attempt', e); });
    const out = { kind: 'kenokip-backup', version: 3, createdAtMs: Date.now(), createdAt: new Date().toISOString(), reason,
      projectId: projectId(), farm: null, finance: null, meta: {}, collections: {}, counts: {}, skipped: BACKUP_SKIP, errors: [] };
    const farm = await db.collection('farms').doc('kenokip').get(); // must succeed: a backup without the farm record is useless
    out.farm = farm.exists ? farm.data() : null;
    // Any other document in "farms" (none today) is kept too, so nothing in
    // that collection can be left out without notice.
    try {
      const others = (await readAll(db.collection('farms'))).filter(function (x) { return x.id !== 'kenokip'; });
      if (others.length) { out.collections.farms = others.map(function (x) { return Object.assign({ _id: x.id }, x.data()); }); out.counts.farms = others.length; }
    } catch (e) { out.errors.push({ where: 'farms (other records)', error: String(e && e.message || e).slice(0, 200) }); }
    let cols = [];
    try { cols = (await db.listCollections()).map(function (c) { return c.id; }); }
    catch (e) { out.errors.push({ where: 'list collections', error: String(e && e.message || e).slice(0, 200) }); }
    for (const c of cols.sort()) {
      if (BACKUP_SKIP[c] || c === 'farms') continue;
      try {
        const docs = await readAll(db.collection(c));
        const rows = [];
        for (const x of docs) {
          const row = Object.assign({ _id: x.id }, x.data());
          for (const sub of (BACKUP_SUBS[c] || [])) {
            const subDocs = await readAll(x.ref.collection(sub));
            if (subDocs.length) row['_' + sub] = subDocs.map(function (y) { return Object.assign({ _id: y.id }, y.data()); });
          }
          rows.push(row);
        }
        if (c === 'meta') rows.forEach(function (r) { const id = r._id; const d = Object.assign({}, r); delete d._id; out.meta[id] = d; });
        else if (c === 'finance') { const f = rows.find(function (r) { return r._id === 'kenokip'; }); out.finance = f || null; out.collections.finance = rows; }
        else out.collections[c] = rows;
        out.counts[c] = rows.length;
      } catch (e) {
        out.errors.push({ where: c, error: String(e && e.message || e).slice(0, 200) });
        logger.error('backup: could not copy ' + c, e);
      }
    }
    const json = JSON.stringify(out, function (k, v) { return v && typeof v.toMillis === 'function' ? { _ts: v.toMillis() } : v; });
    const gz = zlib.gzipSync(Buffer.from(json));
    const sha256 = crypto.createHash('sha256').update(gz).digest('hex');
    const name = 'backups/' + nairobiISO() + '_' + Date.now() + '_' + reason + '.json.gz';
    const docsTotal = Object.keys(out.counts).reduce(function (n, k) { return n + out.counts[k]; }, 0);
    await bucket().file(name).save(gz, { contentType: 'application/gzip', resumable: false, metadata: { metadata: {
      reason, byUid: byUid || 'schedule', rawBytes: String(json.length), version: '3', sha256,
      docs: String(docsTotal), collections: String(Object.keys(out.counts).length), errors: String(out.errors.length),
      errorList: out.errors.map(function (e) { return e.where; }).join(', ').slice(0, 500) } } });
    // Read the stored file back and check it: it must unpack, hold the farm
    // record and have exactly the counts written above. A backup is only
    // called "verified" after this passes.
    const check = await verifyStoredBackup(name, out.counts, sha256);
    await bucket().file(name).setMetadata({ metadata: { verified: check.ok ? 'yes' : 'no', verifyProblem: (check.problem || '').slice(0, 300) } }).catch(function (e) { logger.error('backup: could not mark verified', e); });
    await INDEX.doc(indexId(name)).set({ name, sha256, bytes: gz.length, counts: out.counts, docs: docsTotal, reason, byUid: byUid || 'schedule',
      createdAtMs: out.createdAtMs, errors: out.errors.map(function (e) { return e.where; }), verified: check.ok, verifyProblem: check.problem || null })
      .catch(function (e) { logger.error('backup: could not write index', e); });
    await STATUS_REF.set({ lastAppBackup: { name, atMs: Date.now(), reason, docs: docsTotal, sha256,
      errors: out.errors.map(function (e) { return e.where; }), verified: check.ok, verifyProblem: check.problem || null },
      appBackupAttempt: { reason, startedAtMs, finishedAtMs: Date.now() } }, { merge: true })
      .catch(function (e) { logger.error('backup: could not write status', e); });
    if (!check.ok) await audit(byUid ? { uid: byUid, token: { role: 'administrator' } } : null, 'backup-unverified', name + ' — ' + check.problem);
    if (out.errors.length) {
      await audit(byUid ? { uid: byUid, token: { role: 'administrator' } } : null, 'backup-incomplete',
        name + ' — could not copy: ' + out.errors.map(function (e) { return e.where; }).join(', '));
    }
    // Retention: keep the newest N backups (Settings, default 26 — about 6
    // months of weekly ones). Old files are only removed after a complete,
    // verified backup, so a run of failed backups can never delete the
    // good ones; the newest 3 verified backups are always kept.
    if (check.ok && !out.errors.length) {
      try { await pruneBackups((await backupSettings()).keepCount); } catch (e) { logger.error('backup prune failed', e); }
    }
    return { name, bytes: gz.length, rawBytes: json.length, gz, json, counts: out.counts, errors: out.errors, docs: docsTotal, verified: check.ok, verifyProblem: check.problem || null };
  }
  async function pruneBackups(keep) {
    const [files] = await bucket().getFiles({ prefix: 'backups/' });
    files.sort(function (a, b) { return a.name < b.name ? 1 : -1; }); // newest first (names start with the date and time)
    let verifiedSeen = 0;
    const removed = [];
    files.forEach(function (f, i) {
      const v = ((f.metadata || {}).metadata || {}).verified === 'yes';
      if (v) verifiedSeen++;
      if (i < keep) return;
      if (v && verifiedSeen <= KEEP_VERIFIED_ALWAYS) return;
      removed.push(f);
    });
    for (const f of removed) {
      await f.delete().catch(function (e) { logger.error('backup: could not delete ' + f.name, e); });
      await INDEX.doc(indexId(f.name)).delete().catch(function () {});
    }
    if (removed.length) logger.info('backup retention: removed ' + removed.length + ' old backup(s), keeping ' + keep);
    return removed.length;
  }
  async function verifyStoredBackup(name, counts, sha256) {
    try {
      const [buf] = await bucket().file(name).download();
      if (sha256 && crypto.createHash('sha256').update(buf).digest('hex') !== sha256) return { ok: false, problem: 'stored file differs from what was written' };
      const b = JSON.parse(zlib.gunzipSync(buf).toString('utf8'));
      if (b.kind !== 'kenokip-backup') return { ok: false, problem: 'not a farm backup' };
      if (!b.farm) return { ok: false, problem: 'farm record missing' };
      for (const c of Object.keys(counts)) {
        const have = c === 'meta' ? Object.keys(b.meta || {}).length : (b.collections && b.collections[c] ? b.collections[c].length : 0);
        if (have !== counts[c]) return { ok: false, problem: c + ': ' + have + ' in file, ' + counts[c] + ' expected' };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, problem: 'could not read back: ' + String(e && e.message || e).slice(0, 200) };
    }
  }
  async function backupSettings() {
    const s = await db.collection('meta').doc('backupSettings').get();
    const d = s.exists ? s.data() : {};
    return { weekly: d.weekly !== false, email: d.email === true, dailyExport: d.dailyExport === true, exportBucket: d.exportBucket || null,
      keepCount: clampInt(d.keepCount, KEEP_MIN, KEEP_MAX, KEEP_DEFAULT) };
  }
  const saveBackupSettings = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireOwner(request);
    await accountsec.requireStepUp(request, 'change the backup settings');
    const d = request.data || {};
    const exportBucket = d.exportBucket ? str(d.exportBucket, 100).replace(/^gs:\/\//, '') : null;
    if (exportBucket && !/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(exportBucket)) throw new HttpsError('invalid-argument', 'That is not a valid bucket name.');
    const keepCount = clampInt(d.keepCount, KEEP_MIN, KEEP_MAX, KEEP_DEFAULT);
    await db.collection('meta').doc('backupSettings').set({ weekly: d.weekly !== false, email: d.email === true, dailyExport: d.dailyExport === true, exportBucket, keepCount, updatedAtMs: Date.now(), updatedBy: auth.uid });
    await audit(auth, 'backup-settings', 'Weekly backup ' + (d.weekly !== false ? 'on' : 'off') + ' · email copy ' + (d.email === true ? 'on' : 'off') + ' · daily export ' + (d.dailyExport === true ? 'on' : 'off') + ' · keep ' + keepCount + ' backups');
    return { ok: true };
  });
  async function recordFailure(reason, e, byUid) {
    const problem = String(e && e.message || e).slice(0, 300);
    logger.error('backup failed (' + reason + ')', e);
    await STATUS_REF.set({ lastAppBackupFailure: { reason, atMs: Date.now(), problem } }, { merge: true }).catch(function () {});
    await audit(byUid ? { uid: byUid, token: { role: 'administrator' } } : null, 'backup-failed', 'Backup (' + reason + ') failed: ' + problem.slice(0, 200));
    return problem;
  }
  const backupNow = onCall({ region: 'us-central1', memory: '1GiB', timeoutSeconds: 300 }, async (request) => {
    const auth = requireOwner(request);
    let r;
    try { r = await makeBackup('manual', auth.uid); }
    catch (e) { const problem = await recordFailure('manual', e, auth.uid); throw new HttpsError('internal', 'The backup failed: ' + problem); }
    await audit(auth, 'backup-made', r.name + ' (' + Math.round(r.bytes / 1024) + ' KB, ' + r.docs + ' records)');
    return { ok: true, name: r.name, kb: Math.round(r.bytes / 1024), docs: r.docs, errors: r.errors.map(function (e) { return e.where; }) };
  });
  // retryCount: if a run fails or is cut off, Cloud Scheduler runs it again
  // (up to twice); each failure is recorded and emailed straight away.
  const weeklyBackup = onSchedule({ schedule: '40 2 * * 0', timeZone: 'Africa/Nairobi', region: 'us-central1', secrets: MAIL_SECRETS, memory: '1GiB', timeoutSeconds: 540, retryCount: 2 }, async () => {
    const st = await backupSettings();
    if (!st.weekly) return;
    let r;
    try { r = await makeBackup('weekly'); }
    catch (e) {
      const problem = await recordFailure('weekly', e);
      await notifyAdmins('Backup FAILED – Kenokip Farm – ' + nairobiISO(), 'This week\'s farm backup failed',
        'The weekly backup could not be made: ' + problem + '. It will be tried again automatically. If you get this email again, open the app → Settings → Backup & data and press "Back up now".', 'backup-alert');
      throw e; // let the scheduler retry
    }
    try {
      if (!st.email) return;
      const owners = await db.collection('users').where('role', '==', 'administrator').get();
      for (const o of owners.docs) {
        const to = o.data().email; if (!to) continue;
        const tpl = mailer.templates.notification({ subject: 'Weekly backup – Kenokip Farm – ' + nairobiISO(), title: 'Your weekly farm backup', body: (r.errors.length ? 'WARNING: this backup is incomplete — these parts could not be copied: ' + r.errors.map(function (e) { return e.where; }).join(', ') + '. Press "Back up now" in the app, and check again next week. ' : '') + 'Attached is this week\'s backup of all farm records (' + r.docs + ' records, ' + Math.round(r.bytes / 1024) + ' KB, compressed). Keep this email: you can restore from it in the app (Settings → Backup & data). It contains private farm and staff details — don\'t forward it.' });
        if (r.bytes < 15 * 1024 * 1024) tpl.attachments = [{ filename: 'kenokip-backup-' + nairobiISO() + '.json.gz', content: r.gz, contentType: 'application/gzip' }];
        await mailer.send(mailCreds(), to, tpl, 'backup-email');
      }
    } catch (e) {
      logger.error('weekly backup email failed', e); // the backup itself is saved; only the email copy failed
      await audit(null, 'backup-email-failed', 'Weekly backup saved, but the email copy failed: ' + String(e && e.message || e).slice(0, 200));
    }
  });
  // ---- Daily managed export ------------------------------------------------------
  // Google's own full-database export (every collection, every field type,
  // including the ones the app backup leaves out on purpose) into a
  // separate Cloud Storage bucket that only the owner's Google account can
  // read. Off until the owner has made the bucket and turned it on (see
  // docs/RECOVERY.md). Restoring one is done with `gcloud firestore import`
  // into the staging project first, never straight into the live farm.
  function projectId() { try { return process.env.GCLOUD_PROJECT || (admin.options && admin.options.projectId) || (admin.app && admin.app().options.projectId) || ''; } catch (e) { return ''; } }
  function exportBucketName(st) { return st.exportBucket || (projectId() + '-firestore-backups'); }
  function adminClient() {
    const { v1 } = require('@google-cloud/firestore');
    return new v1.FirestoreAdminClient();
  }
  async function startExport(st) {
    const client = adminClient();
    const prefix = nairobiISO() + '_' + Date.now();
    const [op] = await client.exportDocuments({
      name: client.databasePath(projectId(), '(default)'),
      outputUriPrefix: 'gs://' + exportBucketName(st) + '/' + prefix,
      collectionIds: [],
    });
    const status = { operation: op.name, prefix, bucket: exportBucketName(st), startedAtMs: Date.now(), state: 'running' };
    await db.collection('meta').doc('backupStatus').set({ lastExport: status }, { merge: true });
    return status;
  }
  // Is the last export finished, error-free, and are its files really in
  // the bucket? Only then is it marked verified.
  async function checkExport(last) {
    if (!last || !last.operation) return { state: 'none' };
    const client = adminClient();
    const op = await client.checkExportDocumentsProgress(last.operation);
    if (!op.done) return { state: 'running' };
    if (op.error) return { state: 'failed', problem: String(op.error.message || op.error).slice(0, 300) };
    const md = op.metadata || {};
    const docs = md.progressDocuments ? Number(md.progressDocuments.completedWork || 0) : null;
    const [files] = await admin.storage().bucket(last.bucket).getFiles({ prefix: last.prefix + '/' });
    const hasMeta = files.some(function (f) { return /overall_export_metadata$/.test(f.name); });
    if (!hasMeta) return { state: 'failed', problem: 'export finished but its files are not in the bucket' };
    return { state: 'ok', docs, files: files.length, verifiedAtMs: Date.now() };
  }
  const dailyExport = onSchedule({ schedule: '15 3 * * *', timeZone: 'Africa/Nairobi', region: 'us-central1', timeoutSeconds: 120, retryCount: 2 }, async () => {
    const st = await backupSettings();
    if (!st.dailyExport) return;
    try { await startExport(st); }
    catch (e) {
      logger.error('dailyExport failed to start', e);
      await db.collection('meta').doc('backupStatus').set({ lastExport: { state: 'failed', startedAtMs: Date.now(), problem: String(e && e.message || e).slice(0, 300) } }, { merge: true });
      await audit(null, 'backup-failed', 'Daily export could not start: ' + String(e && e.message || e).slice(0, 200));
      throw e; // let the scheduler retry; the morning check emails if it still failed
    }
  });
  // Every morning: check the last export and the last app backup; if
  // anything is late, failed or unverified, email the owner and log it.
  async function healthProblems(st, status, now) {
    const problems = [];
    if (st.dailyExport) {
      const ex = status.lastExport || {};
      if (ex.state === 'failed') problems.push('The last daily export failed: ' + (ex.problem || 'unknown error') + '.');
      else if (!ex.startedAtMs || now - ex.startedAtMs > 30 * 3600 * 1000) problems.push('No daily export has started in the last 30 hours.');
      else if (ex.state === 'running') problems.push('The last daily export has not finished.');
    }
    const fail = status.lastAppBackupFailure;
    if (fail && fail.atMs && (!status.lastAppBackup || !status.lastAppBackup.atMs || fail.atMs > status.lastAppBackup.atMs)) {
      problems.push('The last backup attempt (' + (fail.reason || 'backup') + ') failed: ' + (fail.problem || 'unknown error') + '.');
    }
    const rs = status.restore;
    if (rs && rs.inProgress && rs.untilMs && now > rs.untilMs) problems.push('A restore (' + (rs.name || '') + ') was cut off before it finished. Open Settings → Backup & data and run the restore again ("add back missing records" is safe to repeat).');
    else if (rs && rs.result && rs.result.status === 'incomplete' && rs.finishedAtMs && now - rs.finishedAtMs < 48 * 3600 * 1000) problems.push('The last restore did not finish completely (' + ((rs.result.failedParts || []).concat(rs.result.backupGaps || []).join(', ') || 'see the change log') + ').');
    const at = status.appBackupAttempt;
    if (at && at.startedAtMs && !at.finishedAtMs && now - at.startedAtMs > 2 * 3600 * 1000 && !(fail && fail.atMs >= at.startedAtMs)) {
      problems.push('A backup (' + (at.reason || 'backup') + ') started but never finished — it was probably cut off.');
    }
    if (st.weekly) {
      const ab = status.lastAppBackup || {};
      if (!ab.atMs || now - ab.atMs > 8 * 24 * 3600 * 1000) problems.push('No app backup in the last 8 days.');
      else {
        if (ab.errors && ab.errors.length) problems.push('The last app backup is incomplete (' + ab.errors.join(', ') + ').');
        if (ab.verified === false) problems.push('The last app backup failed its check: ' + (ab.verifyProblem || '') + '.');
      }
    }
    return problems;
  }
  const backupHealthCheck = onSchedule({ schedule: '0 8 * * *', timeZone: 'Africa/Nairobi', region: 'us-central1', secrets: MAIL_SECRETS, timeoutSeconds: 120 }, async (event) => {
    if (!(await claimOnce(db, scheduleKey('backupHealthCheck', event)))) return;
    const st = await backupSettings();
    const ref = db.collection('meta').doc('backupStatus');
    const snap = await ref.get();
    const status = snap.exists ? snap.data() : {};
    if (st.dailyExport && status.lastExport && status.lastExport.state === 'running') {
      try {
        const r = await checkExport(status.lastExport);
        status.lastExport = Object.assign({}, status.lastExport, r);
        await ref.set({ lastExport: status.lastExport }, { merge: true });
      } catch (e) {
        status.lastExport = Object.assign({}, status.lastExport, { state: 'failed', problem: 'could not check: ' + String(e && e.message || e).slice(0, 200) });
        await ref.set({ lastExport: status.lastExport }, { merge: true });
      }
    }
    try { const rs = await db.collection('meta').doc('restoreStatus').get(); if (rs.exists) status.restore = rs.data(); } catch (e) { logger.error('health check: could not read restore status', e); }
    const problems = await healthProblems(st, status, Date.now());
    await ref.set({ lastCheck: { atMs: Date.now(), ok: !problems.length, problems } }, { merge: true });
    if (!problems.length) return;
    await audit(null, 'backup-alert', problems.join(' ').slice(0, 280));
    await notifyAdmins('Backup problem – Kenokip Farm – ' + nairobiISO(), 'Your farm backups need attention',
      problems.join(' ') + ' Open the app → Settings → Backup & data to see the details, and press "Back up now" if the app backup is missing.', 'backup-alert');
  });

  const listBackups = onCall({ region: 'us-central1' }, async (request) => {
    requireOwner(request);
    const [files] = await bucket().getFiles({ prefix: 'backups/' });
    const list = files.map(function (f) {
      const m = f.metadata || {}, cm = m.metadata || {};
      return { name: f.name, kb: Math.round(Number(m.size || 0) / 1024), reason: cm.reason || '', createdMs: m.timeCreated ? Date.parse(m.timeCreated) : 0,
        version: Number(cm.version || 2), docs: cm.docs != null ? Number(cm.docs) : null, errors: Number(cm.errors || 0), errorList: cm.errorList || '',
        verified: cm.verified === 'yes' ? true : cm.verified === 'no' ? false : null, fingerprint: cm.sha256 ? cm.sha256.slice(0, 12) : null };
    }).sort(function (a, b) { return b.createdMs - a.createdMs; });
    return { backups: list.slice(0, 40) };
  });
  const getBackup = onCall({ region: 'us-central1', memory: '512MiB' }, async (request) => {
    const auth = requireOwner(request);
    const name = str(request.data && request.data.name, 200);
    if (!/^backups\/[\w.-]+\.json\.gz$/.test(name)) throw new HttpsError('invalid-argument', 'Unknown backup.');
    const [buf] = await bucket().file(name).download();
    const json = zlib.gunzipSync(buf).toString('utf8');
    await audit(auth, 'backup-downloaded', name);
    return { name, json };
  });

  // ---- Archives (old years moved out of the live farm record) -----------------------
  const saveArchive = onCall({ region: 'us-central1', memory: '512MiB', timeoutSeconds: 120 }, async (request) => {
    const auth = requireOwner(request);
    const d = request.data || {};
    const year = clampInt(d.year, 2000, 2100, 0);
    if (!year || year >= Number(nairobiISO().slice(0, 4))) throw new HttpsError('invalid-argument', 'You can only archive a year that has ended.');
    const data = d.data && typeof d.data === 'object' ? d.data : null;
    if (!data) throw new HttpsError('invalid-argument', 'Nothing to archive.');
    const json = JSON.stringify({ kind: 'kenokip-archive', year, createdAtMs: Date.now(), byUid: auth.uid, data });
    if (json.length > 9 * 1024 * 1024) throw new HttpsError('invalid-argument', 'That year is too big to archive in one go.');
    await makeBackup('before-archive-' + year, auth.uid); // safety copy first
    const path = 'archives/' + year + '_' + Date.now() + '.json.gz';
    await bucket().file(path).save(zlib.gzipSync(Buffer.from(json)), { contentType: 'application/gzip', resumable: false });
    const counts = {}; Object.keys(data).forEach(function (k) { counts[k] = Array.isArray(data[k]) ? data[k].length : 0; });
    await db.collection('archives').doc(String(year)).set({ year, path, counts, atMs: Date.now(), byUid: auth.uid, kb: Math.round(json.length / 1024), restored: false });
    await audit(auth, 'year-archived', year + ' · ' + Object.keys(counts).map(function (k) { return counts[k] + ' ' + k; }).join(', '));
    return { ok: true, path };
  });
  const getArchive = onCall({ region: 'us-central1', memory: '512MiB' }, async (request) => {
    const auth = requireOwner(request);
    const year = clampInt(request.data && request.data.year, 2000, 2100, 0);
    const s = await db.collection('archives').doc(String(year)).get();
    if (!s.exists) throw new HttpsError('not-found', 'No archive for that year.');
    const [buf] = await bucket().file(s.data().path).download();
    if (request.data && request.data.markRestored) await s.ref.set({ restored: true, restoredAtMs: Date.now() }, { merge: true });
    await audit(auth, request.data && request.data.markRestored ? 'archive-restored' : 'archive-downloaded', String(year));
    return { year, json: zlib.gunzipSync(buf).toString('utf8') };
  });

  const migrateMoneyRecords = require('./money')(admin, db).migrateTrigger(platform, makeBackup);

  return { makeBackup, BACKUP_SKIP, INDEX, indexId, healthProblems, checkExport, pruneBackups, backupSettings, triggers: { dailyExport, backupHealthCheck, migrateMoneyRecords, saveFarmProfile, saveSecuritySettings, forceSignOut, saveBackupSettings, backupNow, weeklyBackup, listBackups, getBackup, saveArchive, getArchive } };
};
