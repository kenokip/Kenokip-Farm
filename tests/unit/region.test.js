// Cloud Functions regions (L6). Checks the read-only region tools and the
// guard rails that stop a function being moved to another region before
// the things that call it are ready:
//  - the app calls every callable through firebase.functions(), which means
//    us-central1, so a callable moved elsewhere would stop working;
//  - payment webhooks are reached through MPESA_CALLBACK_BASE_URL, URLs
//    registered with Safaricom/IntaSend, and the Hosting rewrites, all of
//    which name us-central1;
//  - the staging latency probe stays out of the app's deploys and never
//    writes or runs on production.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
let failed = 0;
function check(name, ok) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) failed++; }

const ra = require(path.join(root, 'tools', 'region-audit.js'));
const repo = ra.repoInventory();
check('inventory reads every exported function (' + repo.length + ')', repo.length > 150 && repo.every((r) => r.id && r.region && r.kind));
check('all functions are 2nd gen', repo.every((r) => r.gen === '2nd'));
const kinds = {}; repo.forEach((r) => { kinds[r.kind] = (kinds[r.kind] || 0) + 1; });
check('kinds found: callable, https, schedule, firestore', kinds.callable > 100 && kinds.https >= 10 && kinds.schedule >= 5 && kinds.firestore >= 5);
check('no function keeps instances always on (min instances 0)', repo.every((r) => !r.minInstances));
const wb = repo.find((r) => r.id === 'weeklyBackup');
check('weekly backup settings read from the code (1 GiB, 540 s, 2 retries)', wb && wb.memoryMb === 1024 && wb.timeoutS === 540 && wb.retry === 2);

// Client and integrations expect us-central1.
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const clientRegion = /firebase\.app\(\)\.functions\(\s*'([a-z0-9-]+)'/.exec(app);
const expected = clientRegion ? clientRegion[1] : 'us-central1';
const strayCallables = repo.filter((r) => r.kind === 'callable' && r.region !== expected).map((r) => r.id);
check('every callable is in the region the app calls (' + expected + ')' + (strayCallables.length ? ': moved without the app — ' + strayCallables.join(', ') : ''), !strayCallables.length);
const fb = JSON.parse(fs.readFileSync(path.join(root, 'firebase.json'), 'utf8'));
const rewrites = (fb.hosting && fb.hosting.rewrites) || [];
const wrong = rewrites.filter((w) => w.function && repo.find((r) => r.id === w.function.functionId && r.region !== w.function.region));
check('Hosting rewrites for webhooks point at the region each function is in', rewrites.length > 0 && !wrong.length);
const hooks = ['mpesaStkCallback', 'c2bConfirmation', 'c2bValidation', 'mpesaB2CResult', 'intasendCollectionWebhook', 'intasendSendMoneyWebhook'];
check('payment webhooks stay in us-central1 (their URLs are registered with Safaricom/IntaSend)', hooks.every((h) => (repo.find((r) => r.id === h) || {}).region === 'us-central1'));
const sensorUrl = /https:\/\/([a-z0-9-]+)-'\+FIREBASE_CONFIG\.projectId\+'\.cloudfunctions\.net\/sensorIngest/.exec(app);
check('sensor ingest URL in the app matches the function region', sensorUrl && sensorUrl[1] === (repo.find((r) => r.id === 'sensorIngest') || {}).region);

// Analysis against a deployed list and a Firestore location.
const deployed = { result: repo.map((r) => ({ id: r.id, platform: 'gcfv2', region: [r.region], runtime: 'nodejs22', availableMemoryMb: r.memoryMb || 256, timeoutSeconds: r.timeoutS || 60, callableTrigger: r.kind === 'callable' ? {} : undefined, httpsTrigger: r.kind === 'https' ? {} : undefined, scheduleTrigger: r.kind === 'schedule' ? { schedule: r.trigger } : undefined, eventTrigger: r.kind === 'firestore' ? { eventType: 'google.cloud.firestore.document.v1.written', retry: false } : undefined })) };
const dep = ra.deployedInventory(JSON.stringify(deployed));
check('deployed list parsed (' + dep.length + ')', dep.length === repo.length && dep[0].region === 'us-central1');
const nam5 = ra.analyse(dep, ra.firestoreLocation(JSON.stringify({ name: 'projects/x/databases/(default)', locationId: 'nam5' })));
check('Firestore in nam5 → functions next to it are us-central1, none far away', nam5.regionNearFirestore === 'us-central1' && nam5.farFromFirestore.length === 0 && nam5.triggersOutOfPlace.length === 0);
const eur3 = ra.analyse(dep, 'eur3');
check('Firestore in eur3 → every function and trigger flagged as cross-region', eur3.regionNearFirestore === 'europe-west1' && eur3.farFromFirestore.length === dep.length && eur3.triggersOutOfPlace.length === kinds.firestore);
check('differences: none when deployed matches the code', ra.diff(repo, dep).length === 0);
const changed = JSON.parse(JSON.stringify(deployed)); changed.result.find((x) => x.id === 'weeklyBackup').timeoutSeconds = 60;
changed.result = changed.result.filter((x) => x.id !== 'restoreBackup');
const d2 = ra.diff(repo, ra.deployedInventory(JSON.stringify(changed)));
check('differences: names a changed timeout and a missing function', d2.some((x) => /weeklyBackup: timeoutS code=540 deployed=60/.test(x)) && d2.some((x) => /restoreBackup: not deployed/.test(x)));
check('markdown inventory has one row per function', ra.markdown(repo).split('\n').filter((l) => /^\| [a-zA-Z]/.test(l)).length === repo.length + 1);

// Latency summary.
const rl = require(path.join(root, 'tools', 'region-latency.js'));
const s = rl.summarise('africa-south1', { status: 200, ms: 1800 }, [
  { status: 200, ms: 120, json: { firestoreReadMs: [150, 160, 170] } },
  { status: 200, ms: 100, json: { firestoreReadMs: [140, 150, 160] } },
  { status: 500, ms: 30 },
]);
check('latency: medians, cold start, failures and estimate', s.coldMs === 1800 && s.rttMedianMs === 110 && s.rttMinMs === 100 && s.firestoreReadMedianMs === 155 && s.estimatedCallableMs === 110 + 3 * 155 && s.failed === 1);

// The staging probe.
const probe = fs.readFileSync(path.join(root, 'tools', 'region-probe', 'index.js'), 'utf8');
check('probe refuses the production project', /PRODUCTION_PROJECT = 'kenokip-farm'/.test(probe) && /=== PRODUCTION_PROJECT\) \{ res\.status\(403\)/.test(probe));
check('probe never writes to Firestore', !/\.(set|add|update|delete|create)\(/.test(probe.replace(/res\.set\(/g, '')));
check('probe is capped at one instance', /maxInstances: 1/.test(probe));
const probeCfg = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'region-probe', 'firebase.json'), 'utf8'));
check('probe has its own codebase, not in the app\'s firebase.json', probeCfg.functions[0].codebase === 'regionprobe' && fb.functions.every((f) => f.codebase !== 'regionprobe' && !/region-probe/.test(f.source)));


// "Only once" guard for background work (functions/once.js).
const once = require(path.join(root, 'functions', 'once.js'));
function fakeDb() {
  const docs = new Map();
  return {
    docs,
    collection(c) {
      return {
        doc(id) { const k = c + '/' + id; return { create: async (d) => { if (docs.has(k)) { const e = new Error('6 ALREADY_EXISTS: Document already exists'); e.code = 6; throw e; } docs.set(k, d); }, ref: k }; },
        where(f, op, v) { return { limit: () => ({ get: async () => { const hits = [...docs.entries()].filter(([k, d]) => k.indexOf(c + '/') === 0 && d[f] < v).map(([k]) => ({ ref: k })); return { empty: !hits.length, size: hits.length, docs: hits }; } }) }; },
      };
    },
    batch() { const del = []; return { delete: (r) => del.push(r), commit: async () => del.forEach((r) => docs.delete(r)) }; },
  };
}
(async () => {
  const db = fakeDb();
  const ev = { id: 'abc123' };
  const first = await once.claimOnce(db, once.eventKey(ev));
  const second = await once.claimOnce(db, once.eventKey(ev));
  check('same Firestore event twice (two regions or a redelivery): only the first runs', first === true && second === false);
  const t = '2026-12-21T04:00:00.000Z';
  const a = await once.claimOnce(db, once.scheduleKey('dailySummary', { scheduleTime: t }));
  const b = await once.claimOnce(db, once.scheduleKey('dailySummary', { scheduleTime: t }));
  const c = await once.claimOnce(db, once.scheduleKey('dailySummary', { scheduleTime: '2026-12-22T04:00:00.000Z' }));
  check('scheduled job fired by two copies at the same time: one email run; next day runs again', a && !b && c);
  check('no key (direct call in tests): runs, nothing recorded', (await once.claimOnce(db, null)) === true && db.docs.size === 3);
  const broken = { collection: () => ({ doc: () => ({ create: async () => { throw new Error('UNAVAILABLE'); } }) }) };
  check('Firestore error: runs anyway (a rare duplicate beats a lost alert)', (await once.claimOnce(broken, 'k')) === true);
  [...db.docs.keys()].slice(0, 2).forEach((k) => { db.docs.get(k).atMs = Date.now() - once.KEEP_MS - 1000; });
  check('claims older than a week are pruned, newer kept', (await once.pruneClaims(db)) === 2 && db.docs.size === 1);
  const src = (f) => fs.readFileSync(path.join(root, 'functions', f), 'utf8');
  const guarded = [['audit.js', /claimOnce\(db, eventKey\(event\)\)/], ['hr.js', /claimOnce\(db, eventKey\(event\)\)[\s\S]*claimOnce\(db, eventKey\(event\)\)/], ['accountsec.js', /claimOnce\(db, eventKey\(event\)\)/],
    ['notices.js', /scheduleKey\('dailySummary'[\s\S]*scheduleKey\('weeklySummary'/], ['digest.js', /scheduleKey\('weeklyDigest'/], ['privacyGuard.js', /scheduleKey\('birthdayReminder'/], ['farmsettings.js', /scheduleKey\('backupHealthCheck'/]];
  check('every emailing/notifying trigger and job is guarded', guarded.every(([f, re]) => re.test(src(f))));
  check('backups (retried on failure) are NOT guarded, so a retry still runs', !/scheduleKey\('weeklyBackup'|scheduleKey\('dailyExport'/.test(src('farmsettings.js')));
  check('eventClaims left out of backups', /eventClaims:/.test(src('farmsettings.js')));
  console.log(failed ? failed + ' check(s) failed' : 'All region checks passed');
  process.exit(failed ? 1 : 0);
})();
