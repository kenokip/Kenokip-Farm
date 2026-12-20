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
'use strict';
const { onRequest } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');

const REGIONS = ['us-central1', 'europe-west1', 'africa-south1'];
const PRODUCTION_PROJECT = 'kenokip-farm';
const STARTED = Date.now();
let served = 0;

admin.initializeApp();

exports.regionProbe = onRequest({ region: REGIONS, maxInstances: 1, memory: '256MiB', timeoutSeconds: 30, cors: false }, async (req, res) => {
  const project = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '';
  if (project === PRODUCTION_PROJECT) { res.status(403).json({ error: 'The region probe only runs on staging.' }); return; }
  const n = Math.max(1, Math.min(5, Number(req.query.n) || 3));
  const reads = [];
  for (let i = 0; i < n; i++) {
    const t = Date.now();
    await admin.firestore().collection('_regionProbe').doc('nothing-here').get();
    reads.push(Date.now() - t);
  }
  served += 1;
  res.set('Cache-Control', 'no-store');
  res.json({
    region: process.env.FUNCTION_REGION || null,
    service: process.env.K_SERVICE || null,
    firestoreReadMs: reads,
    instanceAgeMs: Date.now() - STARTED,
    requestsOnThisInstance: served,
  });
});
