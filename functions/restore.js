// Full restore from a backup file (backups/… made by makeBackup in
// farmsettings.js): the farm record, the Finance ledger, settings (meta)
// and every other backed-up collection, including payroll salary history.
//
// Safety rules, in order:
//   1. Owner only, and only after typing RESTORE in the app.
//   2. "Preview" first: shows, per part, how many records would be created,
//      overwritten or left alone. Nothing is written by a preview.
//   3. A fresh safety backup is made before anything is written. If that
//      backup is incomplete, the restore stops.
//   4. Records that exist now but are not in the backup are NEVER deleted.
//   5. The activity log and the team list are only ever topped up (missing
//      entries added back), never overwritten.
//   6. After writing, every restored record is read back and compared with
//      the backup; the result is returned and written to the audit log.
//
// Not in any backup, so not restored (see BACKUP_SKIP): passwords/PIN
// hashes/authenticator secrets, dates of birth, sensor keys and readings.
// Sign-in accounts (Firebase Authentication) are not in Firestore at all —
// see docs/RECOVERY.md for how those are protected.
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const zlib = require('zlib');
const { Timestamp } = require('firebase-admin/firestore');

const NEVER_OVERWRITE = { auditLog: 1, users: 1 };
// Live status records: putting back an old copy would only mislead.
const SKIP_META = { backupStatus: 1, restoreStatus: 1, appUpdate: 1 };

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

// Turns a parsed backup into a list of parts, each a list of
// { path, data, subs: { salaryHistory: [ {id, data} ] } }.
function partsOf(b) {
  const parts = {};
  if (b.farm) parts.farm = [{ col: 'farms', id: 'kenokip', data: b.farm }];
  const cols = b.collections || {};
  if (!cols.finance && b.finance) cols.finance = [Object.assign({ _id: 'kenokip' }, b.finance)];
  if (b.meta && Object.keys(b.meta).length) parts.meta = Object.keys(b.meta).filter(function (id) { return !SKIP_META[id]; }).map(function (id) { return { col: 'meta', id, data: b.meta[id] }; });
  Object.keys(cols).forEach(function (c) {
    if (!Array.isArray(cols[c])) return;
    parts[c] = cols[c].filter(function (r) { return r && r._id; }).map(function (r) {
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

module.exports = function (admin, db, platform, backups) {
  const { audit, requireOwner } = platform;
  const bucket = function () { return admin.storage().bucket(); };
  const STATUS = db.collection('meta').doc('restoreStatus');

  async function loadBackup(name) {
    if (!/^backups\/[\w.-]+\.json\.gz$/.test(name || '')) throw new HttpsError('invalid-argument', 'Unknown backup.');
    const [buf] = await bucket().file(name).download();
    const b = JSON.parse(zlib.gunzipSync(buf).toString('utf8'), revive());
    if (!b || b.kind !== 'kenokip-backup') throw new HttpsError('failed-precondition', 'That file is not a farm backup.');
    return b;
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

  // Per part: how many in the backup, how many would be created, how many
  // differ (overwritten with "replace"), how many already match, and how
  // many exist now that the backup doesn't have (always left alone).
  async function plan(b, wanted) {
    const parts = partsOf(b), rows = [];
    for (const p of Object.keys(parts).sort()) {
      if (wanted && wanted.indexOf(p) < 0) continue;
      const items = parts[p];
      const snaps = await getMany(items);
      let create = 0, differ = 0, match = 0;
      snaps.forEach(function (s, i) { if (!s.exists) create++; else if (same(s.data(), items[i].data)) match++; else differ++; });
      let now = null;
      if (p !== 'farm' && p !== 'meta') {
        try { now = (await db.collection(p).count().get()).data().count; } catch (e) { now = null; }
      }
      rows.push({ part: p, inBackup: items.length, create, differ, match, onlyNow: now == null ? null : Math.max(0, now - differ - match),
        topUpOnly: !!NEVER_OVERWRITE[p], subRecords: items.reduce(function (n, it) { return n + Object.keys(it.subs || {}).reduce(function (m, k) { return m + it.subs[k].length; }, 0); }, 0) });
    }
    return { parts, rows };
  }

  async function writeAll(parts, rows, strategy) {
    const bw = db.bulkWriter();
    let written = 0, failed = 0;
    const errors = [];
    bw.onWriteError(function (err) {
      if (err.code === 6) return false; // already exists on a top-up: fine
      if (err.failedAttempts < 3) return true;
      failed++; if (errors.length < 20) errors.push(err.documentRef.path + ': ' + String(err.message).slice(0, 120));
      return false;
    });
    bw.onWriteResult(function () { written++; });
    for (const r of rows) {
      const topUp = strategy === 'missing' || r.topUpOnly;
      for (const it of parts[r.part]) {
        const ref = db.collection(it.col).doc(it.id);
        (topUp ? bw.create(ref, it.data) : bw.set(ref, it.data)).catch(function () {}); // outcome counted in onWriteError/onWriteResult
        Object.keys(it.subs || {}).forEach(function (sub) {
          it.subs[sub].forEach(function (s) {
            const sref = ref.collection(sub).doc(s.id);
            (topUp ? bw.create(sref, s.data) : bw.set(sref, s.data)).catch(function () {});
          });
        });
      }
    }
    await bw.close();
    return { written, failed, errors };
  }

  // Reads every record back. With "replace" every record must now match the
  // backup; with "missing" every record must at least exist.
  async function verify(parts, rows, strategy) {
    let checked = 0, ok = 0;
    const problems = [];
    for (const r of rows) {
      const items = parts[r.part];
      const snaps = await getMany(items);
      snaps.forEach(function (s, i) {
        checked++;
        const good = s.exists && ((strategy === 'missing' || r.topUpOnly) ? true : same(s.data(), items[i].data));
        if (good) ok++; else if (problems.length < 20) problems.push(items[i].col + '/' + items[i].id);
      });
      for (const it of items) {
        for (const sub of Object.keys(it.subs || {})) {
          const subSnaps = await db.collection(it.col).doc(it.id).collection(sub).get();
          const have = {}; subSnaps.docs.forEach(function (d) { have[d.id] = 1; });
          it.subs[sub].forEach(function (s) { checked++; if (have[s.id]) ok++; else if (problems.length < 20) problems.push(it.col + '/' + it.id + '/' + sub + '/' + s.id); });
        }
      }
    }
    return { checked, ok, problems };
  }

  async function restoreFromBackup(name, opts) {
    opts = opts || {};
    const strategy = opts.strategy === 'replace' ? 'replace' : 'missing';
    const b = await loadBackup(name);
    const p = await plan(b, opts.parts);
    if (opts.preview) return { preview: true, strategy, rows: p.rows, backup: { createdAt: b.createdAt, version: b.version || 2, errors: (b.errors || []).length } };
    const safety = await backups.makeBackup('before-restore', opts.byUid);
    if (safety.errors.length && !opts.allowIncompleteSafety) {
      throw new HttpsError('failed-precondition', 'Restore stopped: the safety backup made first is incomplete (' + safety.errors.map(function (e) { return e.where; }).join(', ') + '). Nothing was changed.');
    }
    await STATUS.set({ inProgress: true, startedAtMs: Date.now(), untilMs: Date.now() + 15 * 60 * 1000, name, byUid: opts.byUid || null });
    let w, v;
    try {
      w = await writeAll(p.parts, p.rows, strategy);
      v = await verify(p.parts, p.rows, strategy);
    } finally {
      await STATUS.set({ inProgress: false, finishedAtMs: Date.now() }, { merge: true });
    }
    return { preview: false, strategy, rows: p.rows, safetyBackup: safety.name, written: w.written, failed: w.failed, writeErrors: w.errors, verified: v };
  }

  const restoreBackup = onCall({ region: 'us-central1', memory: '1GiB', timeoutSeconds: 540 }, async (request) => {
    const auth = requireOwner(request);
    const d = request.data || {};
    const name = String(d.name || '').slice(0, 200);
    const parts = Array.isArray(d.parts) && d.parts.length ? d.parts.map(function (x) { return String(x).slice(0, 60); }) : null;
    const preview = d.mode !== 'restore';
    if (!preview && d.confirm !== 'RESTORE') throw new HttpsError('failed-precondition', 'Type RESTORE to confirm.');
    const r = await restoreFromBackup(name, { preview, strategy: d.strategy, parts, byUid: auth.uid });
    if (!preview) {
      const total = r.rows.reduce(function (n, x) { return n + x.inBackup; }, 0);
      await audit(auth, r.verified.ok === r.verified.checked && !r.failed ? 'backup-restored' : 'backup-restore-problems',
        name + ' · ' + r.strategy + ' · ' + total + ' records · verified ' + r.verified.ok + '/' + r.verified.checked + (r.failed ? ' · ' + r.failed + ' failed' : '') + ' · safety copy ' + r.safetyBackup);
      logger.info('restore finished', { name, strategy: r.strategy, written: r.written, failed: r.failed, verified: r.verified.ok + '/' + r.verified.checked });
    }
    return r;
  });

  return { restoreFromBackup, partsOf, triggers: { restoreBackup } };
};
