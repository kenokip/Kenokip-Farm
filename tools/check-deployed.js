#!/usr/bin/env node
// Do the Cloud Functions running on a Firebase project match this
// repository? Lists functions that are in the code but not deployed (the
// deploy hasn't been run, or failed), and deployed functions that are no
// longer in the code, with each one's last deploy time.
//
//   firebase login                       (on the owner's computer)
//   cd functions && npm ci && cd ..
//   node tools/check-deployed.js --project kenokip-farm
//
// Read-only: it runs `firebase functions:list` and changes nothing.
// `--from-file list.json` reads a saved `firebase functions:list --json`
// output instead (no network).
//
// Names alone can't prove the deployed CODE is the latest; the report also
// shows when each function was last deployed, to compare with the date of
// the last merge to main.
'use strict';
const path = require('path'), fs = require('fs');
const { spawnSync } = require('child_process');

function repoFunctions() {
  process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-kenokip';
  process.env.FUNCTIONS_CONTROL_API = 'true';
  const exp = require(path.join(__dirname, '..', 'functions', 'index.js'));
  const out = {};
  Object.keys(exp).forEach(function (k) {
    const e = exp[k] && exp[k].__endpoint;
    if (e) out[k] = { region: (e.region || ['us-central1'])[0], kind: e.callableTrigger ? 'callable' : e.httpsTrigger ? 'https' : e.scheduleTrigger ? 'schedule' : e.eventTrigger ? 'event' : 'other' };
  });
  return out;
}

function deployedFrom(json) {
  const d = JSON.parse(json);
  const list = (d.result || d || []);
  const out = {};
  list.forEach(function (f) {
    const id = f.id || f.entryPoint || String(f.name || '').split('/').pop();
    if (id) out[id] = { region: f.region || null, updated: f.updateTime || f.updatedAt || null, runtime: f.runtime || null };
  });
  return out;
}

function compare(repo, deployed) {
  const missing = Object.keys(repo).filter(function (k) { return !deployed[k]; }).sort();
  const extra = Object.keys(deployed).filter(function (k) { return !repo[k]; }).sort();
  const region = Object.keys(repo).filter(function (k) { return deployed[k] && deployed[k].region && deployed[k].region !== repo[k].region; }).sort();
  const times = Object.keys(deployed).map(function (k) { return deployed[k].updated; }).filter(Boolean).sort();
  return { inRepo: Object.keys(repo).length, deployed: Object.keys(deployed).length, missing, extra, region, oldestDeploy: times[0] || null, newestDeploy: times[times.length - 1] || null, ok: !missing.length && !region.length };
}

// Runs the Firebase CLI: the installed `firebase` command if there is one,
// otherwise through npx. On Windows these are .cmd files, which Node only
// starts through the shell (the project id is checked above, so it is safe).
function listDeployed(project) {
  const args = ['functions:list', '--json', '--project', project];
  const opts = { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
  const cli = (cmd, a) => process.platform === 'win32'
    ? spawnSync([cmd].concat(a.map((x) => '"' + x + '"')).join(' '), Object.assign({}, opts, { shell: true }))
    : spawnSync(cmd, a, opts);
  let r = cli('firebase', args);
  if (r.error && r.error.code === 'ENOENT' || (process.platform === 'win32' && r.status !== 0 && /not recognized/i.test(r.stderr || ''))) {
    r = cli('npx', ['firebase'].concat(args));
  }
  return r;
}

function main() {
  const a = {}; const all = process.argv.slice(2);
  all.forEach(function (x, i) { if (x.indexOf('--') === 0) a[x.slice(2)] = all[i + 1]; });
  let json;
  if (a['from-file']) json = fs.readFileSync(a['from-file'], 'utf8');
  else {
    if (!a.project) { console.error('Usage: node tools/check-deployed.js --project <firebase-project-id>'); process.exit(2); }
    if (!/^[a-z0-9-]+$/.test(a.project)) { console.error('That is not a Firebase project id: ' + a.project); process.exit(2); }
    const r = listDeployed(a.project);
    if (r.error || r.status !== 0) {
      console.error('Could not list deployed functions: ' + String((r.error && r.error.message) || r.stderr || r.stdout || 'no output').slice(0, 500));
      console.error('Instead, run:  firebase functions:list --json --project ' + a.project + ' > deployed.json');
      console.error('then:          node tools/check-deployed.js --from-file deployed.json');
      process.exit(2);
    }
    json = r.stdout;
  }
  const c = compare(repoFunctions(), deployedFrom(json));
  console.log('Functions in this repository: ' + c.inRepo + ' · deployed: ' + c.deployed);
  console.log('Last deploys: oldest ' + (c.oldestDeploy || '?') + ', newest ' + (c.newestDeploy || '?'));
  console.log(c.missing.length ? 'NOT DEPLOYED (' + c.missing.length + '): ' + c.missing.join(', ') : 'Every function in the repository is deployed.');
  if (c.region.length) console.log('IN A DIFFERENT REGION: ' + c.region.join(', '));
  if (c.extra.length) console.log('Deployed but no longer in the repository (' + c.extra.length + '): ' + c.extra.join(', '));
  console.log(c.ok ? 'MATCH (by name and region).' : 'DOES NOT MATCH — deploy the functions from the current main branch.');
  if (c.ok) console.log('This does not show WHICH version of the code is live. Check "Last deployed" in the Firebase console (Build -> Functions) after a deploy.');
  process.exit(c.ok ? 0 : 1);
}

module.exports = { compare, deployedFrom, repoFunctions };
if (require.main === module) main();
