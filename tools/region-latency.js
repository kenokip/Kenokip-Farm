#!/usr/bin/env node
// Measures, from THIS computer, how fast each candidate Cloud Functions
// region answers, using the staging-only probe in tools/region-probe.
// Run it on a computer in Kenya (where the farm's users are), after
// deploying the probe to staging:
//
//   firebase firestore:databases:create probe-eur3 --location eur3 --project kenokip-farm-staging-5c97d
//   firebase deploy --config tools/region-probe/firebase.json --only functions --project kenokip-farm-staging-5c97d
//   node tools/region-latency.js --project kenokip-farm-staging-5c97d
//
// Options: --rounds 15 (warm requests per region), --regions a,b,c
//          --db probe-eur3 (default; the empty eur3 database that stands in
//          for production's) or --db "(default)" (staging's own, nam5)
//          --json (machine-readable output)
//
// For each region it reports:
//   cold   the first request (includes starting an instance if none was warm)
//   rtt    median time for a whole warm request from here (network + function)
//   fs     median time for one Firestore read, measured inside the function
//   est.   rtt + 3 × fs: a typical callable that reads three documents
//
// Read-only. Sends plain GET requests to the probe and nothing else.
'use strict';
const https = require('https');

const DEFAULT_REGIONS = ['us-central1', 'europe-west1', 'africa-south1'];
const PRODUCTION_PROJECT = 'kenokip-farm';

function median(xs) {
  const s = xs.slice().sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function get(url) {
  return new Promise((resolve) => {
    const t = Date.now();
    const req = https.get(url, { headers: { 'Cache-Control': 'no-cache' }, timeout: 30000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(body); } catch (e) { /* not JSON */ }
        resolve({ ms: Date.now() - t, status: res.statusCode, json, error: res.statusCode === 200 ? null : String((json && json.error) || body).slice(0, 120) });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ ms: Date.now() - t, status: 0, error: e.message }));
  });
}

function summarise(region, cold, warm) {
  const ok = warm.filter((r) => r.status === 200);
  const fs = [];
  ok.forEach((r) => (r.json && r.json.firestoreReadMs || []).forEach((x) => fs.push(x)));
  const rtt = median(ok.map((r) => r.ms));
  const fsMed = median(fs);
  return {
    region,
    ok: ok.length, failed: warm.length - ok.length,
    coldMs: cold.status === 200 ? cold.ms : null,
    coldError: cold.status === 200 ? null : (cold.error || 'HTTP ' + cold.status),
    rttMedianMs: rtt,
    rttMinMs: ok.length ? Math.min.apply(null, ok.map((r) => r.ms)) : null,
    firestoreReadMedianMs: fsMed,
    estimatedCallableMs: rtt !== null && fsMed !== null ? rtt + 3 * fsMed : null,
  };
}

async function probe(project, region, rounds, db) {
  const url = 'https://' + region + '-' + project + '.cloudfunctions.net/regionProbe?n=3&db=' + encodeURIComponent(db);
  const cold = await get(url);
  const warm = [];
  for (let i = 0; i < rounds; i++) warm.push(await get(url));
  return summarise(region, cold, warm);
}

async function main() {
  const a = {}; const all = process.argv.slice(2);
  all.forEach((x, i) => { if (x.indexOf('--') === 0) a[x.slice(2)] = (all[i + 1] && all[i + 1].indexOf('--') !== 0) ? all[i + 1] : true; });
  if (!a.project || !/^[a-z0-9-]+$/.test(a.project)) { console.error('Usage: node tools/region-latency.js --project <staging-project-id>'); process.exit(2); }
  if (a.project === PRODUCTION_PROJECT) { console.error('The probe only runs on staging. Use the staging project id.'); process.exit(2); }
  const rounds = Math.max(3, Math.min(50, Number(a.rounds) || 15));
  const regions = a.regions ? String(a.regions).split(',') : DEFAULT_REGIONS;
  const db = typeof a.db === 'string' ? a.db : 'probe-eur3';
  const out = [];
  for (const r of regions) out.push(await probe(a.project, r, rounds, db));
  if (a.json) { console.log(JSON.stringify({ project: a.project, database: db, rounds, at: new Date().toISOString(), results: out }, null, 2)); return; }
  console.log('Region latency from this computer · database ' + db + ' · ' + rounds + ' warm requests per region · ' + new Date().toISOString());
  console.log('region          cold     rtt(med)  rtt(min)  fs read   est. callable (rtt + 3 reads)');
  out.forEach((s) => {
    const p = (v, w) => String(v === null ? '—' : v + ' ms').padEnd(w);
    console.log(s.region.padEnd(16) + p(s.coldMs, 9) + p(s.rttMedianMs, 10) + p(s.rttMinMs, 10) + p(s.firestoreReadMedianMs, 10) + p(s.estimatedCallableMs, 10) + (s.failed ? '  (' + s.failed + ' failed)' : '') + (s.coldError ? '  first call: ' + s.coldError : ''));
  });
  const errs = out.filter((s) => s.coldError);
  if (errs.length && errs.every((s) => /NOT_FOUND|does not exist|database/i.test(s.coldError))) console.log('The probe database is missing: create it first (see the top of this file), or pass --db "(default)".');
  console.log('Run it at a few different times of day; network times vary.');
}

module.exports = { median, summarise };
if (require.main === module) main();
