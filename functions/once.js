// "Do this only once" for background functions.
//
// Firestore triggers can be delivered more than once (Eventarc is
// at-least-once), and while a function is being moved to another region
// both the old and the new copy can be running for a while. Either way the
// same event or the same scheduled run reaches the code twice. For work
// that must not repeat (emails, notifications, audit entries) the handler
// first claims a key; only the first caller gets it.
//
// The claim is a document in `eventClaims` created with create(), which
// fails if it already exists, so two copies racing each other still get
// one winner. Keys:
//   Firestore trigger:  'ev_' + event.id           (the event's own id)
//   Scheduled job:      job name + '_' + scheduleTime (the planned run time,
//                       the same for every copy of the job)
// With no key (a test calling the handler directly) nothing is claimed and
// the work runs. If Firestore itself fails, the work runs too: a rare
// duplicate is better than a lost audit entry or alert.
//
// Claims are removed after a week by pruneNotifications (notices.js).
'use strict';
const logger = require('firebase-functions/logger');

const COLLECTION = 'eventClaims';
const KEEP_MS = 7 * 24 * 3600 * 1000;

function cleanKey(k) { return String(k).replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 300); }

function eventKey(event) { return event && event.id ? 'ev_' + event.id : null; }
function scheduleKey(name, event) { return event && event.scheduleTime ? name + '_' + event.scheduleTime : null; }

async function claimOnce(db, key) {
  if (!key) return true;
  try {
    await db.collection(COLLECTION).doc(cleanKey(key)).create({ atMs: Date.now() });
    return true;
  } catch (e) {
    if (e && (e.code === 6 || e.code === 'already-exists' || /ALREADY_EXISTS/.test(String(e.message)))) {
      logger.info('skipped: already handled', { key });
      return false;
    }
    logger.warn('could not record the run, carrying on', { key, error: String(e && e.message || e) });
    return true;
  }
}

async function pruneClaims(db, nowMs) {
  const cutoff = (nowMs || Date.now()) - KEEP_MS;
  let removed = 0;
  for (let round = 0; round < 10; round++) {
    const old = await db.collection(COLLECTION).where('atMs', '<', cutoff).limit(400).get();
    if (old.empty) break;
    const batch = db.batch(); old.docs.forEach((d) => batch.delete(d.ref)); await batch.commit();
    removed += old.size;
  }
  return removed;
}

module.exports = { claimOnce, eventKey, scheduleKey, pruneClaims, COLLECTION, KEEP_MS };
