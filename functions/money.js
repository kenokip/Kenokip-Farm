// Income and expense records — where they live, and the one-time move.
//
// Until the move, incomes and expenses are arrays inside the shared farm
// record (farms/kenokip), which every team member's device downloads in
// full. After the move, each record is its own document in the `incomes` and
// `expenses` collections. Firestore rules then let the administrator,
// co-administrator and Financial Staff read them all, and anyone else read
// only the records they recorded themselves (recordedByUid) — so a farmhand
// can still edit the egg sale they logged, but can no longer see the farm's
// money.
//
// The farm record carries `moneySplit` once moved; every helper here checks
// it, so the backend works the same before and after the move.
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');

const LISTS = ['incomes', 'expenses'];

module.exports = function (admin, db) {
  const FARM_REF = db.collection('farms').doc('kenokip');
  const col = function (list) { return db.collection(list); };
  function isSplit(farmData) { return !!(farmData && farmData.moneySplit); }

  // Firestore refuses `undefined`; records saved by the app never need it.
  function clean(rec) { return JSON.parse(JSON.stringify(rec)); }

  // Farm data with incomes/expenses filled in from wherever they live —
  // for summaries, digests and backups that expect the old shape.
  async function withMoney(farmData) {
    farmData = farmData || {};
    if (!isSplit(farmData)) return farmData;
    const snaps = await Promise.all(LISTS.map(function (l) { return col(l).get(); }));
    const out = Object.assign({}, farmData);
    LISTS.forEach(function (l, i) { out[l] = snaps[i].docs.map(function (d) { return d.data(); }); });
    return out;
  }

  // Inside a transaction that has ALREADY read farmSnap: create, replace or
  // (entry === null) delete one income record, in whichever place it lives.
  // Only writes, so it can follow any other reads in the same transaction.
  function txPutIncome(t, farmSnap, incomeId, entry) {
    const farmData = farmSnap && farmSnap.exists ? farmSnap.data() : null;
    if (!farmData) return;
    if (isSplit(farmData)) {
      const ref = col('incomes').doc(incomeId);
      if (entry) t.set(ref, clean(Object.assign({}, entry, { id: incomeId, recordedByUid: entry.recordedByUid || null })));
      else t.delete(ref);
      return;
    }
    const incomes = Array.isArray(farmData.incomes) ? farmData.incomes.slice() : [];
    const idx = incomes.findIndex(function (x) { return x.id === incomeId; });
    if (entry) {
      const next = Object.assign({}, entry, { id: incomeId });
      if (idx >= 0) incomes[idx] = next; else incomes.push(next);
    } else if (idx >= 0) {
      incomes.splice(idx, 1);
    } else {
      return;
    }
    t.set(FARM_REF, { incomes }, { merge: true });
  }

  // The one-time move. Administrator only; makes a backup first, copies
  // every record (ids unchanged), checks the copy, and only then removes the
  // arrays from the farm record and marks it moved. Safe to run twice.
  function migrateTrigger(platform, makeBackup) {
    const { audit } = platform;
    return onCall({ region: 'us-central1', memory: '512MiB', timeoutSeconds: 300 }, async (request) => {
      const auth = request.auth;
      if (!auth || auth.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the farm owner (administrator) can do this.');
      const first = await FARM_REF.get();
      if (!first.exists) throw new HttpsError('failed-precondition', 'There is no farm record yet.');
      if (isSplit(first.data())) return { ok: true, already: true, counts: first.data().moneySplit.counts || null };

      const backup = await makeBackup('before-money-move', auth.uid);

      const data = first.data();
      const counts = {};
      for (const list of LISTS) {
        const recs = (Array.isArray(data[list]) ? data[list] : []).filter(function (r) { return r && typeof r.id === 'string' && r.id && r.id.indexOf('/') === -1; });
        counts[list] = recs.length;
        for (let i = 0; i < recs.length; i += 400) {
          const batch = db.batch();
          recs.slice(i, i + 400).forEach(function (r) {
            batch.set(col(list).doc(r.id), clean(Object.assign({}, r, { recordedByUid: r.recordedByUid || null, movedAtMs: Date.now() })));
          });
          await batch.commit();
        }
      }
      // Check the copies before touching the farm record.
      for (const list of LISTS) {
        const n = (await col(list).get()).size;
        if (n < counts[list]) throw new HttpsError('aborted', 'The copy of ' + list + ' looks incomplete (' + n + ' of ' + counts[list] + '). Nothing was removed — try again.');
      }
      // Remove the arrays — but keep any record added to them since the copy
      // started (someone saving at the same moment) by copying it too.
      await db.runTransaction(async (t) => {
        const snap = await t.get(FARM_REF);
        const now = snap.data() || {};
        const late = {};
        LISTS.forEach(function (list) {
          late[list] = (Array.isArray(now[list]) ? now[list] : []).filter(function (r) { return r && r.id && !(data[list] || []).some(function (o) { return o.id === r.id && JSON.stringify(o) === JSON.stringify(r); }); });
        });
        LISTS.forEach(function (list) {
          late[list].forEach(function (r) { t.set(col(list).doc(r.id), clean(Object.assign({}, r, { recordedByUid: r.recordedByUid || null, movedAtMs: Date.now() }))); });
        });
        t.update(FARM_REF, {
          incomes: admin.firestore.FieldValue.delete(),
          expenses: admin.firestore.FieldValue.delete(),
          moneySplit: { atMs: Date.now(), byUid: auth.uid, counts, backup: backup.name },
        });
      });
      await audit(auth, 'money-records-moved', counts.incomes + ' incomes, ' + counts.expenses + ' expenses → secure storage (backup ' + backup.name + ')');
      logger.info('money records moved', counts);
      return { ok: true, counts, backup: backup.name };
    });
  }

  return { isSplit, withMoney, txPutIncome, migrateTrigger, LISTS };
};
