const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport:{width:1280, height:800}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The "cloud" must survive the reload: keep it in sessionStorage of the test origin via init script.
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8');
  const fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const persist = `(function(){ try{ var saved = sessionStorage.getItem('__cloud'); if(saved) window.__SEED_STATE = JSON.parse(saved); }catch(e){} })();`;
  const save = `setInterval(function(){ try{ sessionStorage.setItem('__cloud', JSON.stringify(window.__fakeDocs['farms/kenokip'])); }catch(e){} }, 100);`;
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? seed+persist+fake+save : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1200);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(300); }
  await page.evaluate(()=>{ window.__txFail = {code:'unavailable'}; });
  await page.evaluate(()=>{ const b=document.createElement('button'); b.dataset.action='open-add-egg'; document.body.appendChild(b); b.click(); b.remove(); });
  await page.waitForTimeout(200);
  await page.fill('.modal [name="date"]', '2026-11-04'); await page.fill('.modal [name="eggs"]', '44');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(500);
  await page.evaluate(()=>window.__externalEdit('farms/kenokip', d=>{ d.expenses.push({id:'while-closed', date:'2026-11-30', category:'Other', amount:5, note:''}); }, true));
  await page.waitForTimeout(300);
  await page.reload(); await page.waitForTimeout(1500);
  const pick2 = await page.$('#panel [data-action^="select-sector"]'); if(pick2){ await pick2.click(); await page.waitForTimeout(800); }
  const d = await page.evaluate(()=>window.__fakeDocs['farms/kenokip']);
  const ok = d.eggs.some(e=>e.date==='2026-11-04' && e.total===44) && d.expenses.some(x=>x.id==='while-closed');
  console.log((ok?'PASS':'FAIL')+' unsent entry survives closing the app and is merged on reopen');
  console.log(errors.length ? 'JS ERRORS: '+errors.join(' | ') : 'no JS errors');
  process.exitCode = ok?0:1; await browser.close();
})();
