// Full restore from a backup file (backups/… made by makeBackup in
// farmsettings.js): the farm record, the Finance ledger, settings (meta)
// and every other backed-up collection, including payroll salary history.
//
// Safety rules, in order:
//   1. Owner only. A real restore needs RESTORE typed in the app and, when
//      the owner has an authenticator app, its current code.
//   2. The file is checked before anything else: its SHA-256 fingerprint
//      must match the one recorded when it was made (backupIndex and the
//      file's details), it must unpack, and every collection count must
//      match. A changed or damaged file is refused. A backup made on another
//      Firebase project (e.g. the real farm's backup on the test copy) is
//      refused too.
//   3. "Preview" first: date, time, collections, and per collection how
//      many records would be created, overwritten or left alone. Nothing is
//      written by a preview.
//   4. Only one restore at a time (a lock in meta/restoreStatus).
//   5. A fresh safety backup is made before anything is written. If that
//      backup is incomplete or fails its check, the restore stops.
//   6. Records that exist now but are not in the backup are NEVER deleted.
//      The activity log and the team list are only topped up. The live
//      2-step sign-in level is never changed by a restore.
//   7. Each collection is written, then every record read back and compared
//      with the backup. The result lists every collection as restored or
//      failed, with reasons; "complete" is only reported when every
//      collection passed and the backup itself was complete. Progress is
//      kept in meta/restoreStatus so a restore that is cut off shows up.
//   8. The result goes to the audit log either way.
//
// Not in any backup, so not restored (see BACKUP_SKIP and docs/RECOVERY.md):
// passwords/PIN hashes/authenticator secrets, dates of birth, sensor keys and
// readings. Sign-in accounts (Firebase Authentication) are not in Firestore.
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const zlib = require('zlib');
const crypto = require('crypto');
const { Timestamp } = require('firebase-admin/firestore');

const NEVER_OVERWRITE = { auditLog: 1, users: 1 };
// Live status records: putting back an old copy would only mislead.
const SKIP_META = { backupStatus: 1, restoreStatus: 1, appUpdate: 1 };
const LOCK_MS = 35 * 60 * 1000;

// Same encoding as makeBackup: Timestamps were written as {_ts: millis}.
function revive() {
  return function (k, v) {
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && typeof v._ts === 'number') {
      return Timestamp.fromMillis(v._ts);
    }
    return v;
  };
}
function encode(v) {
  return JSON.parse(JSON.stringify(v, function (k, x) { return x && typeof x.toMillis === 'function' ? { _ts: x.toMillis() } : x; }));
}
function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}';
  return JSON.stringify(v);
}
function same(a, b) { return stable(encode(a)) === stable(encode(b)); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function msg(e) { return String(e && e.message || e).slice(0, 160); }

// Turns a parsed backup into a list of parts, each a list of
// { col, id, data, subs: { salaryHistory: [ {id, data} ] } }.
function partsOf(b) {
  const parts = {};
  if (b.farm) parts.farm = [{ col: 'farms', id: 'kenokip', data: b.farm }];
  const cols = Object.assign({}, b.collections || {});
  if (!cols.finance && b.finance) cols.finance = [Object.assign({ _id: 'kenokip' }, b.finance)];
  if (b.meta && Object.keys(b.meta).length) parts.meta = Object.keys(b.meta).filter(function (id) { return !SKIP_META[id]; }).map(function (id) { return { col: 'meta', id, data: b.meta[id] }; });
  Object.keys(cols).forEach(function (c) {
    if (!Array.isArray(cols[c])) return;
    const key = c === 'farms' ? 'farms (other records)' : c;
    parts[key] = cols[c].filter(function (r) { return r && r._id; }).map(function (r) {
      const data = Object.assign({}, r), subs = {};
      delete data._id;
      Object.keys(data).forEach(function (k) {
        if (k.charAt(0) === '_' && Array.isArray(data[k]) && data[k].every(function (s) { return s && s._id; })) {
          subs[k.slice(1)] = data[k].map(function (s) { const d = Object.assign({}, s); delete d._id; return { id: s._id, data: d }; });
          delete data[k];
        }
      });
      return { col: c, id: r._id, data, subs };
    });
  });
  return parts;
}

// Checks a backup file's bytes. `expected` is the fingerprint recorded when
// it was made (null for backups made before fingerprints existed).
function checkFile(buf, expected) {
  const fp = sha256(buf);
  if (expected && expected !== fp) return { ok: false, status: 'changed', sha256: fp, problem: 'The file is not the one that was saved (fingerprint differs). It may have been changed or damaged.' };
  let b;
  try { b = JSON.parse(zlib.gunzipSync(buf).toString('utf8'), revive()); }
  catch (e) { return { ok: false, status: 'unreadable', sha256: fp, problem: 'The file cannot be opened: ' + msg(e) }; }
  if (!b || b.kind !== 'kenokip-backup') return { ok: false, status: 'unreadable', sha256: fp, problem: 'That file is not a farm backup.' };
  if (!b.farm) return { ok: false, status: 'unreadable', sha256: fp, problem: 'The backup has no farm record.' };
  const counts = b.counts || {};
  for (const c of Object.keys(counts)) {
    const have = c === 'meta' ? Object.keys(b.meta || {}).length : ((b.collections || {})[c] || []).length;
    if (have !== counts[c]) return { ok: false, status: 'counts', sha256: fp, problem: c + ': ' + have + ' records in the file, ' + counts[c] + ' when it was made.' };
  }
  return { ok: true, status: expected ? 'verified' : 'no-fingerprint', sha256: fp, backup: b };
}

module.exports = function (admin, db, platform, backups, security) {
  const { audit, requireOwner } = platform;
  const bucket = function () { return admin.storage().bucket(); };
  const STATUS = db.collection('meta').doc('restoreStatus');
  function projectId() { try { return process.env.GCLOUD_PROJECT || (admin.options && admin.options.projectId) || (admin.app && admin.app().options.projectId) || ''; } catch (e) { return ''; } }

  // Downloads and checks a stored backup. Throws only for a bad name or a
  // missing file; integrity problems are returned so the preview can show them.
  async function loadBackup(name) {
    if (!/^backups\/[\w.-]+\.json\.gz$/.test(name || '')) throw new HttpsError('invalid-argument', 'Unknown backup.');
    const file = bucket().file(name);
    let buf, md;
    try { [buf] = await file.download(); [md] = await file.getMetadata(); }
    catch (e) { throw new HttpsError('not-found', 'That backup file could not be read: ' + msg(e)); }
    let idx = null;
    try { const s = await backups.INDEX.doc(backups.indexId(name)).get(); idx = s.exists ? s.data() : null; } catch (e) { idx = null; }
    const metaSha = ((md && md.metadata) || {}).sha256 || null;
    const expected = (idx && idx.sha256) || metaSha;
    if (idx && metaSha && idx.sha256 !== metaSha) return { ok: false, status: 'changed', problem: 'The file details and the backup list disagree about this file. It may have been changed.' };
    return checkFile(buf, expected);
  }

  async function getMany(items) {
    const out = [];
    for (let i = 0; i < items.length; i += 100) {
      const refs = items.slice(i, i + 100).map(function (it) { return db.collection(it.col).doc(it.id); });
      const snaps = await db.getAll.apply(db, refs);
      snaps.forEach(function (s) { out.push(s); });
    }
    return out;
  }

  // The live 2-step sign-in level is set (with everyone's sign-in flags) by
  // the owner's setMfaPolicy; an old copy must not quietly change it.
  async function protectLive(parts) {
    const ss = (parts.meta || []).find(function (it) { return it.id === 'securitySettings'; });
    if (!ss) return;
    const cur = await db.collection('meta').doc('securitySettings').get();
    const live = cur.exists ? cur.data().mfaFor : undefined;
    ss.data = Object.assign({}, ss.data);
    if (live === undefined) delete ss.data.mfaFor; else ss.data.mfaFor = live;
  }

  // Per part: how many in the backup, how many would be created, how many
  // differ (overwritten with "replace"), how many already match, and how
  // many exist now that the backup doesn't have (always left alone).
  async function plan(b, wanted) {
    const parts = partsOf(b), rows = [];
    await protectLive(parts);
    for (const p of Object.keys(parts).sort()) {
      if (wanted && wanted.indexOf(p) < 0) continue;
      const items = parts[p];
      const snaps = await getMany(items);
      let create = 0, differ = 0, match = 0;
      snaps.forEach(function (s, i) { if (!s.exists) create++; else if (same(s.data(), items[i].data)) match++; else differ++; });
      let now = null;
      if (p !== 'farm' && p !== 'meta' && items.length) {
        try { now = (await db.collection(items[0].col).count().get()).data().count; } catch (e) { now = null; }
      }
      rows.push({ part: p, inBackup: items.length, create, differ, match, onlyNow: now == null ? null : Math.max(0, now - differ - match),
        topUpOnly: !!NEVER_OVERWRITE[p], subRecords: items.reduce(function (n, it) { return n + Object.keys(it.subs || {}).reduce(function (m, k) { return m + it.subs[k].length; }, 0); }, 0) });
    }
    if (wanted) wanted.forEach(function (w) { if (!parts[w]) rows.push({ part: w, inBackup: 0, create: 0, differ: 0, match: 0, onlyNow: null, missingFromBackup: true }); });
    return { parts, rows };
  }

  async function writePart(items, topUp) {
    const bw = db.bulkWriter();
    let written = 0, failed = 0;
    const errors = [], pending = {}, alone = [];
    bw.onWriteError(function (err) {
      if (err.code === 6 && topUp) return false; // already exists on a top-up: fine, left as it is
      if (err.failedAttempts < 3 && [3, 6, 7, 9].indexOf(err.code) < 0) return true; // retry passing problems, not bad data
      // Refused data: some servers refuse a whole batch for one bad record,
      // so each refused record is tried again on its own below.
      if (err.code === 3 && pending[err.documentRef.path]) { alone.push(pending[err.documentRef.path]); return false; }
      failed++; if (errors.length < 10) errors.push(err.documentRef.path + ': ' + msg(err));
      return false;
    });
    bw.onWriteResult(function () { written++; });
    // A record Firestore refuses outright (bad field name, too large) fails
    // on its own; the rest of the collection still goes in.
    function put(ref, data) {
      pending[ref.path] = { ref, data };
      try { (topUp ? bw.create(ref, data) : bw.set(ref, data)).catch(function () {}); } // outcome counted in the handlers above
      catch (e) { failed++; if (errors.length < 10) errors.push(ref.path + ': ' + msg(e)); }
    }
    for (const it of items) {
      const ref = db.collection(it.col).doc(it.id);
      put(ref, it.data);
      Object.keys(it.subs || {}).forEach(function (sub) {
        it.subs[sub].forEach(function (s) { put(ref.collection(sub).doc(s.id), s.data); });
      });
    }
    await bw.close();
    for (const a of alone) {
      try { await (topUp ? a.ref.create(a.data) : a.ref.set(a.data)); written++; }
      catch (e) {
        if (e.code === 6 && topUp) continue;
        failed++; if (errors.length < 10) errors.push(a.ref.path + ': ' + msg(e));
      }
    }
    return { written, failed, errors };
  }

  // Reads every record of one part back. With "replace" every record (and
  // sub-record) must now match the backup; with a top-up it must exist.
  async function verifyPart(items, topUp) {
    let checked = 0, ok = 0;
    const problems = [];
    const snaps = await getMany(items);
    snaps.forEach(function (s, i) {
      checked++;
      if (s.exists && (topUp || same(s.data(), items[i].data))) ok++;
      else if (problems.length < 10) problems.push(items[i].col + '/' + items[i].id + (s.exists ? ' (different)' : ' (missing)'));
    });
    for (const it of items) {
      for (const sub of Object.keys(it.subs || {})) {
        const subSnaps = await db.collection(it.col).doc(it.id).collection(sub).get();
        const have = {}; subSnaps.docs.forEach(function (d) { have[d.id] = d.data(); });
        it.subs[sub].forEach(function (s) {
          checked++;
          if (have[s.id] && (topUp || same(have[s.id], s.data))) ok++;
          else if (problems.length < 10) problems.push(it.col + '/' + it.id + '/' + sub + '/' + s.id);
        });
      }
    }
    return { checked, ok, problems };
  }

  async function takeLock(name, byUid) {
    await db.runTransaction(async function (t) {
      const s = await t.get(STATUS);
      const d = s.exists ? s.data() : {};
      if (d.inProgress && d.untilMs > Date.now()) throw new HttpsError('failed-precondition', 'Another restore is already running (started ' + new Date(d.startedAtMs).toISOString().slice(0, 16).replace('T', ' ') + ' UTC). Wait for it to finish.');
      t.set(STATUS, { inProgress: true, startedAtMs: Date.now(), untilMs: Date.now() + LOCK_MS, name, byUid: byUid || null, progress: {}, result: null, interrupted: d.inProgress ? { name: d.name || null, startedAtMs: d.startedAtMs || null } : null });
    });
  }

  function backupInfo(name, chk) {
    const b = chk.backup || {};
    return { name, createdAt: b.createdAt || null, createdAtMs: b.createdAtMs || null, reason: b.reason || null, version: b.version || 2, projectId: b.projectId || null,
      counts: b.counts || {}, errors: (b.errors || []).map(function (e) { return e.where; }), skipped: Object.keys(b.skipped || {}),
      integrity: { ok: chk.ok, status: chk.status, fingerprint: chk.sha256 ? chk.sha256.slice(0, 12) : null, problem: chk.problem || null } };
  }

  // opts: { preview, strategy, parts, byUid, allowNoFingerprint, allowOtherProject, buffer, expectedSha256 }
  async function restoreFromBackup(name, opts) {
    opts = opts || {};
    const strategy = opts.strategy === 'replace' ? 'replace' : 'missing';
    const chk = opts.buffer ? checkFile(opts.buffer, opts.expectedSha256 || null) : await loadBackup(name);
    const info = backupInfo(name, chk);
    if (!chk.ok) {
      if (opts.preview) return { preview: true, strategy, rows: [], backup: info, canRestore: false };
      throw new HttpsError('failed-precondition', 'Restore refused: ' + chk.problem + ' Nothing was changed.');
    }
    const b = chk.backup;
    const here = projectId();
    const otherProject = !!(b.projectId && here && b.projectId !== here);
    const p = await plan(b, opts.parts);
    const blockers = [];
    if (otherProject && !opts.allowOtherProject) blockers.push('This backup was made on another Firebase project (' + b.projectId + '). Backups are only restored into the project they came from.');
    if (chk.status === 'no-fingerprint' && !opts.allowNoFingerprint) blockers.push('This backup was made before fingerprints were added, so it can\'t be proven unchanged. Tick "I accept an unchecked backup" to restore it anyway.');
    if (opts.preview) {
      let last = null;
      try { const s = await STATUS.get(); last = s.exists ? s.data() : null; } catch (e) { last = null; }
      return { preview: true, strategy, rows: p.rows, backup: info, canRestore: !blockers.length || (blockers.length === 1 && chk.status === 'no-fingerprint'),
        blockers, needsUncheckedOk: chk.status === 'no-fingerprint', lastRestore: last && { inProgress: !!last.inProgress, startedAtMs: last.startedAtMs || null, finishedAtMs: last.finishedAtMs || null, status: last.result ? last.result.status : null, name: last.name || null } };
    }
    if (blockers.length) throw new HttpsError('failed-precondition', 'Restore refused: ' + blockers.join(' ') + ' Nothing was changed.');

    await takeLock(name, opts.byUid);
    const results = [];
    let safety = null;
    try {
      try { safety = await backups.makeBackup('before-restore', opts.byUid); }
      catch (e) { throw new HttpsError('failed-precondition', 'Restore stopped: the safety backup made first failed (' + msg(e) + '). Nothing was changed.'); }
      if ((safety.errors.length || safety.verified === false) && !opts.allowIncompleteSafety) {
        throw new HttpsError('failed-precondition', 'Restore stopped: the safety backup made first is ' + (safety.errors.length ? 'incomplete (' + safety.errors.map(function (e) { return e.where; }).join(', ') + ')' : 'unverified (' + safety.verifyProblem + ')') + '. Nothing was changed.');
      }
      for (const r of p.rows) {
        if (r.missingFromBackup) { results.push({ part: r.part, status: 'failed', inBackup: 0, written: 0, failed: 0, checked: 0, ok: 0, problems: ['not in this backup'] }); continue; }
        const topUp = strategy === 'missing' || r.topUpOnly;
        const items = p.parts[r.part];
        let res;
        try {
          const w = await writePart(items, topUp);
          const v = await verifyPart(items, topUp);
          res = { part: r.part, inBackup: r.inBackup, written: w.written, failed: w.failed, checked: v.checked, ok: v.ok,
            problems: w.errors.concat(v.problems).slice(0, 10) };
          res.status = !w.failed && v.ok === v.checked ? 'ok' : 'failed';
        } catch (e) {
          res = { part: r.part, inBackup: r.inBackup, written: 0, failed: r.inBackup, checked: 0, ok: 0, status: 'failed', problems: [msg(e)] };
        }
        results.push(res);
        await STATUS.set({ progress: { [r.part.replace(/[^\w-]/g, '_')]: { status: res.status, ok: res.ok, checked: res.checked, atMs: Date.now() } } }, { merge: true }).catch(function () {});
      }
    } catch (e) {
      await STATUS.set({ inProgress: false, finishedAtMs: Date.now(), result: { status: 'stopped', problem: msg(e) } }, { merge: true }).catch(function () {});
      throw e;
    }
    const failedParts = results.filter(function (x) { return x.status !== 'ok'; }).map(function (x) { return x.part; });
    const backupGaps = info.errors;
    const status = !failedParts.length && !backupGaps.length ? 'complete' : 'incomplete';
    const verified = results.reduce(function (a, x) { a.checked += x.checked; a.ok += x.ok; x.problems.forEach(function (pr) { if (a.problems.length < 20) a.problems.push(pr); }); return a; }, { checked: 0, ok: 0, problems: [] });
    const failed = results.reduce(function (n, x) { return n + x.failed; }, 0);
    const written = results.reduce(function (n, x) { return n + x.written; }, 0);
    await STATUS.set({ inProgress: false, finishedAtMs: Date.now(), result: { status, failedParts, backupGaps, verified: verified.ok + '/' + verified.checked } }, { merge: true });
    return { preview: false, status, strategy, backup: info, rows: p.rows, parts: results, failedParts, backupGaps, safetyBackup: safety && safety.name, written, failed, verified };
  }

  async function ownerHasAuthenticator(uid) {
    try { const s = await db.collection('security').doc(uid).get(); return !!(s.exists && s.data().totpSecret); } catch (e) { return false; }
  }

  const restoreBackup = onCall({ region: 'us-central1', memory: '2GiB', timeoutSeconds: 1800 }, async (request) => {
    const auth = requireOwner(request);
    const d = request.data || {};
    const name = String(d.name || '').slice(0, 200);
    const parts = Array.isArray(d.parts) && d.parts.length ? d.parts.map(function (x) { return String(x).slice(0, 60); }) : null;
    const preview = d.mode !== 'restore';
    const needCode = await ownerHasAuthenticator(auth.uid);
    if (!preview) {
      if (d.confirm !== 'RESTORE') throw new HttpsError('failed-precondition', 'Type RESTORE to confirm.');
      if (needCode) {
        if (!security || !security.verifyTotpForUid) throw new HttpsError('failed-precondition', 'Authenticator check is not available.');
        try { await security.verifyTotpForUid(auth.uid, String(d.code || '').replace(/\s/g, '')); }
        catch (e) { await audit(auth, 'backup-restore-refused', name + ' · wrong authenticator code'); throw e; }
      }
    }
    let r;
    try { r = await restoreFromBackup(name, { preview, strategy: d.strategy, parts, byUid: auth.uid, allowNoFingerprint: d.acceptUnchecked === true }); }
    catch (e) {
      if (!preview) await audit(auth, 'backup-restore-refused', name + ' · ' + msg(e));
      throw e;
    }
    if (preview) { r.needsCode = needCode; return r; }
    const total = r.rows.reduce(function (n, x) { return n + (x.inBackup || 0); }, 0);
    await audit(auth, r.status === 'complete' ? 'backup-restored' : 'backup-restore-problems',
      name + ' · ' + r.strategy + ' · ' + total + ' records · verified ' + r.verified.ok + '/' + r.verified.checked +
      (r.failedParts.length ? ' · FAILED: ' + r.failedParts.join(', ') : '') + (r.backupGaps.length ? ' · not in backup: ' + r.backupGaps.join(', ') : '') + ' · safety copy ' + r.safetyBackup);
    logger.info('restore finished', { name, status: r.status, strategy: r.strategy, written: r.written, failed: r.failed, failedParts: r.failedParts, verified: r.verified.ok + '/' + r.verified.checked });
    return r;
  });

  return { restoreFromBackup, checkFile, partsOf, triggers: { restoreBackup } };
};
