#!/usr/bin/env node
// Where do this project's Cloud Functions actually run, with what
// settings, and how far are they from the Firestore database?
//
//   firebase login                       (on the owner's computer)
//   cd functions && npm ci && cd ..
//   node tools/region-audit.js --project kenokip-farm-staging-5c97d
//   node tools/region-audit.js --project kenokip-farm
//
// Read-only. It runs `firebase functions:list --json` and
// `firebase firestore:databases:get "(default)" --json` and changes nothing.
// Without --project it prints the inventory declared in the code only.
//
// Offline: save the two outputs and pass them in instead:
//   firebase functions:list --json --project P > deployed.json
//   firebase firestore:databases:get "(default)" --json --project P > firestore.json
//   node tools/region-audit.js --from-file deployed.json --firestore-file firestore.json
//
// --md writes the inventory as a Markdown table (for docs/REGION-REPORT.md).
'use strict';
const path = require('path'), fs = require('fs');
const { spawnSync } = require('child_process');

// Firestore locations and the Cloud Functions region next to them.
// A Firestore trigger's Eventarc trigger has to be in the database's own
// location, and Firebase deploys it in the function's region, so a
// Firestore-triggered function belongs in this region.
const FIRESTORE_NEAREST_REGION = {
  nam5: 'us-central1', nam7: 'us-central1', eur3: 'europe-west1',
  'us-central1': 'us-central1', 'us-east1': 'us-east1', 'us-east4': 'us-east4', 'us-west1': 'us-west1',
  'europe-west1': 'europe-west1', 'europe-west2': 'europe-west2', 'europe-west3': 'europe-west3',
  'africa-south1': 'africa-south1', 'me-central1': 'me-central1', 'asia-south1': 'asia-south1',
};

function kindOf(e) {
  if (e.callableTrigger) return 'callable';
  if (e.httpsTrigger) return 'https';
  if (e.scheduleTrigger) return 'schedule';
  if (e.blockingTrigger) return 'blocking';
  if (e.eventTrigger) {
    const t = String(e.eventTrigger.eventType || '');
    if (t.indexOf('firestore') >= 0) return 'firestore';
    if (t.indexOf('storage') >= 0) return 'storage';
    return 'event';
  }
  return 'other';
}

// A setting the code leaves at the platform default comes back from the
// firebase-functions SDK as a reset marker object; show it as "default".
function val(v) { return (v === undefined || v === null || typeof v === 'object') ? null : v; }

function row(id, e) {
  const ev = e.eventTrigger || {};
  return {
    id,
    gen: e.platform === 'gcfv1' ? '1st' : '2nd',
    region: (Array.isArray(e.region) ? e.region[0] : e.region) || 'us-central1',
    kind: kindOf(e),
    trigger: e.scheduleTrigger ? String(e.scheduleTrigger.schedule || '')
      : e.eventTrigger ? ((ev.eventFilterPathPatterns && ev.eventFilterPathPatterns.document) || (ev.eventFilters && (ev.eventFilters.document || ev.eventFilters.bucket)) || ev.eventType)
      : '',
    runtime: e.runtime || null,
    memoryMb: val(e.availableMemoryMb),
    timeoutS: val(e.timeoutSeconds),
    minInstances: val(e.minInstances),
    maxInstances: val(e.maxInstances),
    concurrency: val(e.concurrency),
    cpu: val(e.cpu),
    retry: e.eventTrigger ? !!ev.retry : (e.scheduleTrigger && e.scheduleTrigger.retryConfig && val(e.scheduleTrigger.retryConfig.retryCount)) || null,
    secrets: (e.secretEnvironmentVariables || []).map((s) => s.key).sort(),
    updated: e.updateTime || null,
  };
}

function repoInventory() {
  process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-kenokip';
  process.env.FUNCTIONS_CONTROL_API = 'true';
  const exp = require(path.join(__dirname, '..', 'functions', 'index.js'));
  return Object.keys(exp).filter((k) => exp[k] && exp[k].__endpoint).map((k) => row(k, exp[k].__endpoint))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function deployedInventory(json) {
  const d = JSON.parse(json);
  const list = Array.isArray(d) ? d : (d.result || []);
  return list.map((e) => row(e.id || String(e.name || '').split('/').pop(), e)).sort((a, b) => a.id.localeCompare(b.id));
}

function firestoreLocation(json) {
  if (!json) return null;
  const d = JSON.parse(json);
  const db = d.result || d;
  return db.locationId || null;
}

// What runs where, and which functions sit far from their data.
function analyse(rows, firestoreLoc) {
  const byRegion = {}, byKind = {};
  rows.forEach((r) => {
    byRegion[r.region] = (byRegion[r.region] || 0) + 1;
    byKind[r.kind] = (byKind[r.kind] || 0) + 1;
  });
  const near = firestoreLoc ? FIRESTORE_NEAREST_REGION[firestoreLoc] || null : null;
  const farFromFirestore = near ? rows.filter((r) => r.region !== near).map((r) => r.id) : [];
  const triggersOutOfPlace = near ? rows.filter((r) => r.kind === 'firestore' && r.region !== near).map((r) => r.id) : [];
  const gen1 = rows.filter((r) => r.gen === '1st').map((r) => r.id);
  const minInstances = rows.filter((r) => r.minInstances > 0).map((r) => r.id + '=' + r.minInstances);
  // How many functions share each memory / CPU / concurrency setting.
  const settings = {};
  rows.forEach((r) => { const k = (r.memoryMb || 'default') + ' MB · cpu ' + (r.cpu || 'default') + ' · concurrency ' + (r.concurrency || 'default') + ' · timeout ' + (r.timeoutS || 'default') + ' s'; settings[k] = (settings[k] || 0) + 1; });
  return { total: rows.length, byRegion, byKind, firestoreLocation: firestoreLoc, regionNearFirestore: near, farFromFirestore, triggersOutOfPlace, gen1, minInstances, settings };
}

function diff(repo, deployed) {
  const d = {}; deployed.forEach((r) => { d[r.id] = r; });
  const keys = ['region', 'memoryMb', 'timeoutS', 'minInstances', 'maxInstances'];
  const out = [];
  repo.forEach((r) => {
    const x = d[r.id];
    if (!x) { out.push(r.id + ': not deployed'); return; }
    keys.forEach((k) => {
      // The code leaves most settings at the default; the deployed list
      // shows the value the platform filled in, so only compare where the
      // code sets one.
      if (r[k] !== null && x[k] !== null && String(r[k]) !== String(x[k])) out.push(r.id + ': ' + k + ' code=' + r[k] + ' deployed=' + x[k]);
    });
  });
  return out;
}

function markdown(rows) {
  const h = '| Function | Gen | Region | Kind | Trigger / schedule | Memory MB | Timeout s | Min | Max | Retry | Secrets |\n|---|---|---|---|---|---|---|---|---|---|---|\n';
  return h + rows.map((r) => '| ' + [r.id, r.gen, r.region, r.kind, r.trigger || '', r.memoryMb || 'default', r.timeoutS || 'default', r.minInstances || 0, r.maxInstances || 'default', r.retry === true ? 'yes' : r.retry || 'no', r.secrets.length].join(' | ') + ' |').join('\n') + '\n';
}

// On Windows the CLI is a .cmd file, which Node only starts through the
// shell; there the whole command goes as one string (every argument is a
// fixed word or a checked project id, quoted).
function spawnCli(cmd, args, opts) {
  if (process.platform !== 'win32') return spawnSync(cmd, args, opts);
  return spawnSync([cmd].concat(args.map((x) => '"' + x + '"')).join(' '), Object.assign({}, opts, { shell: true }));
}
function run(args) {
  const opts = { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
  let r = spawnCli('firebase', args, opts);
  if ((r.error && r.error.code === 'ENOENT') || (process.platform === 'win32' && r.status !== 0 && /not recognized/i.test(r.stderr || ''))) r = spawnCli('npx', ['firebase'].concat(args), opts);
  return r;
}

function main() {
  const a = {}; const all = process.argv.slice(2);
  all.forEach((x, i) => { if (x.indexOf('--') === 0) a[x.slice(2)] = (all[i + 1] && all[i + 1].indexOf('--') !== 0) ? all[i + 1] : true; });
  const repo = repoInventory();
  if (a.md) { process.stdout.write(markdown(repo)); return; }

  let deployedJson = null, fsJson = null;
  if (a['from-file']) { deployedJson = fs.readFileSync(a['from-file'], 'utf8'); if (a['firestore-file']) fsJson = fs.readFileSync(a['firestore-file'], 'utf8'); }
  else if (a.project) {
    if (!/^[a-z0-9-]+$/.test(a.project)) { console.error('That is not a Firebase project id: ' + a.project); process.exit(2); }
    const f = run(['functions:list', '--json', '--project', a.project]);
    if (f.error || f.status !== 0) { console.error('Could not list functions: ' + String((f.error && f.error.message) || f.stderr || f.stdout).slice(0, 400)); process.exit(2); }
    deployedJson = f.stdout;
    const g = run(['firestore:databases:get', '(default)', '--json', '--project', a.project]);
    if (!g.error && g.status === 0) fsJson = g.stdout; else console.error('Could not read the Firestore location (continuing): ' + String(g.stderr || '').slice(0, 200));
  }

  if (!deployedJson) {
    const s = analyse(repo, null);
    console.log('Declared in the code (not checked against a project): ' + s.total + ' functions');
    console.log('By region: ' + JSON.stringify(s.byRegion));
    console.log('By kind:   ' + JSON.stringify(s.byKind));
    console.log('Run with --project <id> to read what is actually deployed and where Firestore is.');
    return;
  }

  const dep = deployedInventory(deployedJson);
  const loc = firestoreLocation(fsJson);
  const s = analyse(dep, loc);
  console.log('Deployed functions: ' + s.total + (a.project ? ' on ' + a.project : ''));
  console.log('By region:  ' + JSON.stringify(s.byRegion));
  console.log('By kind:    ' + JSON.stringify(s.byKind));
  console.log('Generation: ' + (s.gen1.length ? s.gen1.length + ' are 1st gen: ' + s.gen1.join(', ') : 'all 2nd gen'));
  console.log('Settings in use:');
  Object.keys(s.settings).sort((x, y) => s.settings[y] - s.settings[x]).forEach((k) => console.log('  ' + String(s.settings[k]).padStart(3) + ' × ' + k));
  console.log('Min instances above 0: ' + (s.minInstances.length ? s.minInstances.join(', ') : 'none (no always-on cost)'));
  console.log('Firestore (default) database location: ' + (loc || 'unknown — see the Firebase console, Firestore → Data, or Settings'));
  if (s.regionNearFirestore) {
    console.log('Functions region next to that database: ' + s.regionNearFirestore);
    console.log(s.farFromFirestore.length ? 'Functions in another region than the database (' + s.farFromFirestore.length + '): every Firestore call crosses regions.' : 'Every function is in the same region as the database.');
    if (s.triggersOutOfPlace.length) console.log('Firestore triggers NOT next to the database: ' + s.triggersOutOfPlace.join(', '));
  } else if (loc) console.log('No known neighbour region for ' + loc + ' — compare by hand.');
  const ds = diff(repo, dep);
  console.log(ds.length ? 'Differences between the code and what is deployed (' + ds.length + '):\n  ' + ds.join('\n  ') : 'Deployed settings match the code where the code sets them.');
  console.log('Cloud Storage bucket location: not readable here. Firebase console → Storage → Files shows it next to the bucket name.');
}

module.exports = { repoInventory, deployedInventory, firestoreLocation, analyse, diff, markdown, row, FIRESTORE_NEAREST_REGION };
if (require.main === module) main();
