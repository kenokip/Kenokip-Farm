// Staging-only latency probe (L6 region assessment).
//
// One small HTTP function deployed as a copy in each candidate region. Each
// copy times a few Firestore reads from where it runs, and the caller
// (tools/region-latency.js on a computer in Kenya) times the whole request.
// Together they show, per region: network time to Kenyan users, time to the
// Firestore database, and cold-start time.
//
// It is NOT part of the app: it lives in its own codebase ("regionprobe")
// with its own firebase.json, so a normal `firebase deploy --only functions`
// never deploys or deletes it. Deploy and remove it only on staging:
//   firebase deploy  --config tools/region-probe/firebase.json --only functions --project kenokip-farm-staging-5c97d
//   firebase functions:delete regionProbe --region <each region> --project kenokip-farm-staging-5c97d
//
// Read-only: it reads one document id that does not exist (a real round
// trip to the database) and writes nothing. It refuses to run on the
// production project. No secrets.
//
// Which database: production's Firestore is in eur3 but staging's
// (default) is in nam5, so timing staging's own database says nothing
// about production. Create an empty database in eur3 on STAGING for the
// measurement and the probe reads that one (?db=probe-eur3):
//   firebase firestore:databases:create probe-eur3 --location eur3 --project kenokip-farm-staging-5c97d
// and delete it afterwards:
//   firebase firestore:databases:delete probe-eur3 --project kenokip-farm-staging-5c97d
'use strict';
const { onRequest } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const { getFirestore } = require('firebase-admin/firestore');

// Only these databases can be named in ?db=.
const DATABASES = ['(default)', 'probe-eur3'];

const REGIONS = ['us-central1', 'europe-west1', 'africa-south1'];
const PRODUCTION_PROJECT = 'kenokip-farm';
const STARTED = Date.now();
let served = 0;

admin.initializeApp();

exports.regionProbe = onRequest({ region: REGIONS, maxInstances: 1, memory: '256MiB', timeoutSeconds: 30, cors: false }, async (req, res) => {
  const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '';
  if (project === PRODUCTION_PROJECT) { res.status(403).json({ error: 'The region probe only runs on staging.' }); return; }
  const n = Math.max(1, Math.min(5, Number(req.query.n) || 3));
  const dbId = DATABASES.indexOf(String(req.query.db || '(default)')) >= 0 ? String(req.query.db || '(default)') : '(default)';
  const db = dbId === '(default)' ? admin.firestore() : getFirestore(admin.app(), dbId);
  const reads = [];
  for (let i = 0; i < n; i++) {
    const t = Date.now();
    await db.collection('_regionProbe').doc('nothing-here').get();
    reads.push(Date.now() - t);
  }
  served += 1;
  res.set('Cache-Control', 'no-store');
  res.json({
    database: dbId,
    service: process.env.K_SERVICE || null,
    firestoreReadMs: reads,
    instanceAgeMs: Date.now() - STARTED,
    requestsOnThisInstance: served,
  });
});
