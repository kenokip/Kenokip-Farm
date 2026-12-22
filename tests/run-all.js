// Runs every automated check: the merge unit tests, then each end-to-end
// test against the real app (served from this folder's parent) with a
// stand-in for Firebase, then — if `--rules` is given — the security-rule
// and backend tests in the Firebase emulator.
//
//   cd tests && npm install && npx playwright install chromium
//   (cd ../functions && npm install)        # needed for --rules
//   node run-all.js            # unit + end-to-end
//   node run-all.js --rules    # also rules & backend (needs Java)
const fs = require('fs'), path = require('path');
const { spawn, spawnSync } = require('child_process');

const PORT = 8765;
function run(label, cmd, args, cwd){
  const r = spawnSync(cmd, args, { cwd, encoding:'utf8', env:Object.assign({}, process.env, {APP_URL:'http://127.0.0.1:'+PORT}), timeout:15*60*1000 });
  const out = (r.stdout||'') + (r.stderr||'');
  const passed = (out.match(/^PASS /gm)||[]).length, failed = (out.match(/^FAIL /gm)||[]).length;
  const jsErr = /JS ERRORS|^ERRORS |^OVERFLOW /m.test(out);
  const ok = r.status===0 && !failed && !jsErr;
  console.log((ok?'✔':'✘')+' '+label+' — '+passed+' passed'+(failed?', '+failed+' FAILED':'')+(jsErr?', problems reported':''));
  if(!ok) console.log(out.split('\n').filter(function(l){ return /^FAIL|ERROR|OVERFLOW|Error/.test(l); }).slice(0,15).map(function(l){ return '    '+l; }).join('\n'));
  return ok;
}

// The app is served by its own process: the tests below run one at a time
// and wait for each other, which would block a server in this process.
const server = spawn(process.execPath, [path.join(__dirname,'serve.js'), String(PORT)], { stdio:'ignore' });
spawnSync(process.execPath, ['-e', 'setTimeout(function(){}, 800)']);
let allOk = true;
allOk = run('Merge (unit)', process.execPath, ['unit/merge.test.js'], __dirname) && allOk;
allOk = run('Webhook secret checks (unit)', process.execPath, ['unit/webhooks.test.js'], __dirname) && allOk;
allOk = run('Server change log (unit)', process.execPath, ['unit/audit.test.js'], __dirname) && allOk;
allOk = run('Test copy (staging) safety (unit)', process.execPath, ['unit/staging.test.js'], __dirname) && allOk;
allOk = run('2-step sign-in (unit)', process.execPath, ['unit/mfa.test.js'], __dirname) && allOk;
allOk = run('Account security (unit)', process.execPath, ['unit/accountsec.test.js'], __dirname) && allOk;
allOk = run('App Check switch (unit)', process.execPath, ['unit/appcheck.test.js'], __dirname) && allOk;
allOk = run('Push token guard (unit)', process.execPath, ['unit/msgguard.test.js'], __dirname) && allOk;
allOk = run('Backup scope (unit)', process.execPath, ['unit/backupscope.test.js'], __dirname) && allOk;
allOk = run('Employee directory (unit)', process.execPath, ['unit/staffdir.test.js'], __dirname) && allOk;
allOk = run('Staff ID badges (unit)', process.execPath, ['unit/badges.test.js'], __dirname) && allOk;
allOk = run('Function regions (unit)', process.execPath, ['unit/region.test.js'], __dirname) && allOk;
allOk = run('Calendar and holidays (unit)', process.execPath, ['unit/calendar.test.js'], __dirname) && allOk;
allOk = run('Automated reports and email (unit)', process.execPath, ['unit/reports.test.js'], __dirname) && allOk;
['saving','saving-reopen','features','animals','money-move','business','employees','directory','shifts','sectors','reports','pdf','devices','payments','staff-settings','recovery','mfa','stepup','badges','theme','calendar','fx','autoreports'].forEach(function(n){
  allOk = run('End-to-end: '+n, process.execPath, ['e2e/'+n+'.test.js'], __dirname) && allOk;
});
server.kill();
if(process.argv.indexOf('--rules')!==-1){
  // The emulator only reads rule files inside its own folder.
  ['firestore.rules','storage.rules'].forEach(function(f){ fs.copyFileSync(path.join(__dirname,'..',f), path.join(__dirname,'rules',f)); });
  const npx = process.platform==='win32' ? 'npx.cmd' : 'npx';
  allOk = run('Security rules + backend (emulator)', npx, ['firebase','emulators:exec','--only','firestore,storage,auth','--project','demo-kenokip',
    'node rules.test.mjs && node money.test.mjs && node hr.test.mjs && node staffdir.test.mjs && node hrtrig.test.mjs && node birthdays.test.mjs && node backup.test.mjs && node restore.test.mjs && node dr.test.mjs && node p1.test.mjs && node mfa.test.mjs && node reports.test.mjs && node resetmfa.test.cjs && node tools.test.cjs'], path.join(__dirname,'rules')) && allOk;
}
console.log(allOk ? '\nAll checks passed.' : '\nSome checks failed — see above.');
process.exit(allOk ? 0 : 1);
