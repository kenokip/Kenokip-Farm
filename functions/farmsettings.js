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
const logger = require('firebase-functions/logger');
const zlib = require('zlib');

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
  // incomes/expenses: their own collections once moved out of the farm
  // record (see money.js) — empty, and harmless, before that.
  const EXTRA = ['payrollEmployees', 'payslips', 'jobs', 'applications', 'contactMessages', 'announcements', 'incomes', 'expenses'];
  async function makeBackup(reason, byUid) {
    const farm = await db.collection('farms').doc('kenokip').get();
    const out = { kind: 'kenokip-backup', version: 2, createdAtMs: Date.now(), createdAt: new Date().toISOString(), reason, farm: farm.exists ? farm.data() : null, meta: {}, collections: {} };
    for (const m of ['farmProfile', 'farmProfilePrivate', 'contactInfo', 'payrollSettings', 'permissions', 'securitySettings']) {
      try { const s = await db.collection('meta').doc(m).get(); if (s.exists) out.meta[m] = s.data(); } catch (e) {}
    }
    for (const c of EXTRA) {
      try { const s = await db.collection(c).limit(5000).get(); out.collections[c] = s.docs.map(function (x) { return Object.assign({ _id: x.id }, x.data()); }); } catch (e) {}
    }
    const json = JSON.stringify(out, function (k, v) { return v && typeof v.toMillis === 'function' ? { _ts: v.toMillis() } : v; });
    const gz = zlib.gzipSync(Buffer.from(json));
    const name = 'backups/' + nairobiISO() + '_' + Date.now() + '_' + reason + '.json.gz';
    await bucket().file(name).save(gz, { contentType: 'application/gzip', resumable: false, metadata: { metadata: { reason, byUid: byUid || 'schedule', rawBytes: String(json.length) } } });
    // Keep the newest 26 backups (about 6 months of weekly ones).
    try {
      const [files] = await bucket().getFiles({ prefix: 'backups/' });
      files.sort(function (a, b) { return a.name < b.name ? 1 : -1; });
      for (const f of files.slice(26)) await f.delete().catch(function () {});
    } catch (e) { logger.error('backup prune failed', e); }
    return { name, bytes: gz.length, rawBytes: json.length, gz, json };
  }
  async function backupSettings() {
    const s = await db.collection('meta').doc('backupSettings').get();
    const d = s.exists ? s.data() : {};
    return { weekly: d.weekly !== false, email: d.email === true };
  }
  const saveBackupSettings = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireOwner(request);
    const d = request.data || {};
    await db.collection('meta').doc('backupSettings').set({ weekly: d.weekly !== false, email: d.email === true, updatedAtMs: Date.now(), updatedBy: auth.uid });
    await audit(auth, 'backup-settings', 'Weekly backup ' + (d.weekly !== false ? 'on' : 'off') + ' · email copy ' + (d.email === true ? 'on' : 'off'));
    return { ok: true };
  });
  const backupNow = onCall({ region: 'us-central1', memory: '512MiB', timeoutSeconds: 120 }, async (request) => {
    const auth = requireOwner(request);
    const r = await makeBackup('manual', auth.uid);
    await audit(auth, 'backup-made', r.name + ' (' + Math.round(r.bytes / 1024) + ' KB)');
    return { ok: true, name: r.name, kb: Math.round(r.bytes / 1024) };
  });
  const weeklyBackup = onSchedule({ schedule: '40 2 * * 0', timeZone: 'Africa/Nairobi', region: 'us-central1', secrets: MAIL_SECRETS, memory: '512MiB', timeoutSeconds: 300 }, async () => {
    try {
      const st = await backupSettings();
      if (!st.weekly) return;
      const r = await makeBackup('weekly');
      if (!st.email) return;
      const owners = await db.collection('users').where('role', '==', 'administrator').get();
      for (const o of owners.docs) {
        const to = o.data().email; if (!to) continue;
        const tpl = mailer.templates.notification({ subject: 'Weekly backup – Kenokip Farm – ' + nairobiISO(), title: 'Your weekly farm backup', body: 'Attached is this week\'s backup of all farm records (' + Math.round(r.bytes / 1024) + ' KB, compressed). Keep this email: you can restore from it in the app (Settings → Backup & data). It contains private farm and staff details — don\'t forward it.' });
        if (r.bytes < 15 * 1024 * 1024) tpl.attachments = [{ filename: 'kenokip-backup-' + nairobiISO() + '.json.gz', content: r.gz, contentType: 'application/gzip' }];
        await mailer.send(mailCreds(), to, tpl, 'backup-email');
      }
    } catch (e) { logger.error('weeklyBackup failed', e); }
  });
  const listBackups = onCall({ region: 'us-central1' }, async (request) => {
    requireOwner(request);
    const [files] = await bucket().getFiles({ prefix: 'backups/' });
    const list = files.map(function (f) {
      const m = f.metadata || {}, cm = m.metadata || {};
      return { name: f.name, kb: Math.round(Number(m.size || 0) / 1024), reason: cm.reason || '', createdMs: m.timeCreated ? Date.parse(m.timeCreated) : 0 };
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

  return { triggers: { migrateMoneyRecords, saveFarmProfile, saveSecuritySettings, forceSignOut, saveBackupSettings, backupNow, weeklyBackup, listBackups, getBackup, saveArchive, getArchive } };
};
