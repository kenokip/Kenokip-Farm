// Settings → Backup & data, as the owner: backup health shows the last
// verified backup and the morning check, saved backups are marked
// Verified, and "Restore everything…" previews before restoring, requires
// typing RESTORE, and sends exactly the ticked parts.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport:{width:1280,height:900}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const now = Date.now();
  const post = 'window.__fakeDocs["meta/backupStatus"] = {lastAppBackup:{name:"backups/x.json.gz", atMs:'+(now-3600000)+', docs:1234, errors:[], verified:true}, lastCheck:{atMs:'+now+', ok:false, problems:["The last daily export failed: bucket missing."]}};'+
    'window.__fakeDocs["meta/backupSettings"] = {weekly:true, email:false, dailyExport:true};'+
    'window.__fnResults = { listBackups: {backups:[{name:"backups/2026-12-19_1_manual.json.gz", kb:120, reason:"manual", createdMs:'+now+', version:3, docs:1234, errors:0, verified:true}]},'+
    '  restoreBackup: function(a){ return a.mode==="restore" ? {preview:false, strategy:a.strategy, rows:[], safetyBackup:"backups/2026-12-19_2_before-restore.json.gz", written:1234, failed:0, verified:{checked:1234, ok:1234, problems:[]}}'+
    '    : {preview:true, strategy:"replace", backup:{createdAt:"2026-12-19T10:00:00Z", version:3}, rows:[{part:"farm", inBackup:1, create:0, differ:1, match:0, onlyNow:null},{part:"incomes", inBackup:900, create:60, differ:2, match:838, onlyNow:4},{part:"auditLog", inBackup:300, create:1, differ:0, match:299, onlyNow:5, topUpOnly:true}]}; } };';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? seed+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(300); }
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  await act('nav:settings'); await page.waitForTimeout(700);
  const text = await page.evaluate(() => document.getElementById('panel').textContent);
  ok(/Backup health/.test(text) && /1,234 records/.test(text) && /Verified/.test(text), 'backup health shows the last backup as verified');
  ok(/Needs attention/.test(text) && /bucket missing/.test(text), 'morning check problems are shown');
  ok(await page.$('input[name="dailyExport"]:checked') !== null, 'daily export switch reflects the setting');
  await act('cloud-backups-list'); await page.waitForTimeout(500);
  ok(await page.$('[data-action^="restore-all-preview:"]') !== null, 'saved backup offers "Restore everything…"');
  await page.evaluate(() => document.querySelector('[data-action^="restore-all-preview:"]').click()); await page.waitForTimeout(700);
  const modal = await page.evaluate(() => (document.querySelector('.modal')||{}).innerText || '');
  ok(/nothing has changed yet/.test(modal) && /Income/.test(modal) && /Only missing entries/.test(modal), 'preview lists each part, what would change, and that the activity log is only topped up');
  // Without RESTORE: refused locally.
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(300);
  let calls = await page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='restoreBackup' && c.data.mode==='restore').length);
  ok(calls === 0, 'nothing restored without typing RESTORE');
  await page.uncheck('.modal input[name="parts"][value="auditLog"]');
  await page.check('.modal input[name="strategy"][value="replace"]');
  await page.fill('.modal input[name="confirm"]', 'RESTORE');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(800);
  const sent = await page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='restoreBackup' && c.data.mode==='restore').map(c => c.data));
  ok(sent.length === 1 && sent[0].strategy==='replace' && sent[0].parts.join()==='farm,incomes' && sent[0].confirm==='RESTORE', 'restore sends the chosen strategy and only the ticked parts');
  const res = await page.evaluate(() => (document.querySelector('.modal')||{}).innerText || '');
  ok(/finished and checked/.test(res) && /1,234 of 1,234/.test(res), 'result shows how many records were read back and matched');
  ok(errors.length === 0, 'no script errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close();
})();
