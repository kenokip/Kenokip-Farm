// End-to-end: merge-on-save against the fake Firebase.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport:{width:1280, height:800}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const fake = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? fake : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1200);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(300); }
  const doc = () => page.evaluate(() => window.__fakeDocs['farms/kenokip']);
  const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
  async function logEggs(n, date){
    await page.evaluate(()=>{ const b=document.createElement('button'); b.dataset.action='open-add-egg'; document.body.appendChild(b); b.click(); b.remove(); });
    await page.waitForTimeout(200);
    await page.fill('.modal [name="date"]', date); await page.fill('.modal [name="eggs"]', String(n));
    await page.click('.modal button[type="submit"]'); await page.waitForTimeout(600);
  }
  // 1. Another device adds an expense; this device hasn't heard yet (silent), then logs eggs.
  await page.evaluate(()=>window.__externalEdit('farms/kenokip', d=>{ d.expenses.push({id:'other-device-exp', date:'2026-11-30', category:'Transport', amount:777, note:'from laptop'}); }, true));
  await logEggs(55, '2026-11-01');
  let d = await doc();
  ok(d.expenses.some(x=>x.id==='other-device-exp'), 'expense saved by another device survives this device\'s save');
  ok(d.eggs.some(x=>x.date==='2026-11-01' && x.total===55), 'this device\'s egg entry saved');
  // 2. Offline: edits stay on the device, then merge on reconnect.
  await ctx.setOffline(true); await page.waitForTimeout(100);
  await logEggs(33, '2026-11-02');
  d = await doc();
  ok(!d.eggs.some(x=>x.date==='2026-11-02' && x.total===33), 'while offline nothing is sent');
  ok((await page.textContent('#sync-chip')).toLowerCase().includes('offline'), 'sync chip says offline');
  const pendingStored = await page.evaluate(()=>localStorage.getItem('coop-ledger-sync-pending'));
  ok(pendingStored==='1', 'unsent change is remembered on the device');
  await page.evaluate(()=>window.__externalEdit('farms/kenokip', d=>{ d.healthRecords.push({id:'vet-rec', date:'2026-11-29', type:'vaccination', title:'Vet visit while phone offline', species:'poultry'}); }, true));
  await ctx.setOffline(false); await page.waitForTimeout(1200);
  d = await doc();
  ok(d.eggs.some(x=>x.date==='2026-11-02' && x.total===33) && d.healthRecords.some(x=>x.id==='vet-rec'), 'back online: offline eggs sent AND vet\'s record kept');
  ok(await page.evaluate(()=>localStorage.getItem('coop-ledger-sync-pending'))===null, 'pending marker cleared after sync');
  // 3. Incoming change while idle shows up on screen.
  await page.evaluate(()=>window.__externalEdit('farms/kenokip', d=>{ d.customers.push({id:'c-new', name:'Zuhura Hotel'}); }));
  await page.waitForTimeout(400);
  ok(await page.evaluate(()=>JSON.parse(localStorage.getItem('coop-ledger-state')).customers.some(c=>c.name==='Zuhura Hotel')), 'other devices\' changes arrive live');
  // 4. Rejected by rules: kept locally, clear message, no retry loop.
  await page.evaluate(()=>{ window.__txFail = {code:'permission-denied'}; });
  const writesBefore = await page.evaluate(()=>window.__writes||0);
  await logEggs(9, '2026-11-03');
  await page.waitForTimeout(1500);
  const toastText = await page.textContent('#toast-root');
  ok(/Not saved to the cloud/.test(toastText), 'permission error explained to the user');
  ok(await page.evaluate(()=>JSON.parse(localStorage.getItem('coop-ledger-state')).eggs.some(e=>e.date==='2026-11-03' && e.total===9)), 'refused change kept on this device');
  ok((await page.evaluate(()=>window.__writes||0))===writesBefore, 'no retry loop after refusal');
  console.log(errors.length ? 'JS ERRORS: '+errors.join(' | ') : 'no JS errors');
  await browser.close();
})();
