// End-to-end: the money move, saving after it, Trash, and a farmhand's restricted view.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
async function boot(browser, claims, cloudKey){
  const ctx = await browser.newContext({ viewport:{width:1366, height:900}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if(m.type()==='error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8');
  const fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const pre = (claims ? 'window.__CLAIMS='+JSON.stringify(claims)+';' : '') + (cloudKey ? 'try{ var c = sessionStorage.getItem("'+cloudKey+'"); if(c){ var all = JSON.parse(c); window.__SEED_STATE = all["farms/kenokip"]; window.__SEED_OTHER = all; } }catch(e){}' : '');
  const post = 'if(window.__SEED_OTHER){ Object.keys(window.__SEED_OTHER).forEach(function(k){ if(k!=="farms/kenokip") window.__fakeDocs[k] = window.__SEED_OTHER[k]; }); }';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? pre+seed.replace('window.__SEED_STATE =', 'window.__SEED_STATE = window.__SEED_STATE ||')+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(400); }
  return {page, ctx, errors};
}
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  let {page, errors} = await boot(browser);
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const docs = () => page.evaluate(() => window.__fakeDocs);
  const panel = () => page.textContent('#panel');
  // Before: dashboard warns the owner
  await act('nav:overview'); await page.waitForTimeout(400);
  ok((await panel()).includes('Protect them in one step'), 'owner sees the "protect money records" alert');
  const incomeBefore = await page.evaluate(()=>JSON.parse(localStorage.getItem('coop-ledger-state')).incomes.reduce((a,x)=>a+x.amount,0));
  await act('nav:settings'); await page.waitForTimeout(400);
  await page.evaluate(()=>{ const b=[...document.querySelectorAll('.card-tab')].find(x=>/Backup/.test(x.textContent)); if(b) b.click(); });
  await page.waitForTimeout(300);
  ok(!!(await page.$('[data-action="money-move"]')), 'Settings shows the "Move money records now" button');
  await act('money-move'); await page.waitForTimeout(200);
  await page.click('#confirm-yes-btn'); await page.waitForTimeout(1200);
  let d = await docs();
  ok(!('incomes' in d['farms/kenokip']) && d['farms/kenokip'].moneySplit, 'farm record no longer holds incomes');
  const incDocs = Object.keys(d).filter(k=>k.startsWith('incomes/'));
  ok(incDocs.length===30, 'all 30 incomes are separate protected records');
  const incomeAfter = await page.evaluate(()=>JSON.parse(localStorage.getItem('coop-ledger-state')).incomes.reduce((a,x)=>a+x.amount,0));
  ok(incomeAfter===incomeBefore, 'app still sees the same income total ('+incomeAfter+')');
  await act('nav:overview'); await page.waitForTimeout(400);
  ok(!(await panel()).includes('Protect them in one step'), 'alert disappears after the move');
  // Add an expense after the move
  await act('open-add-expense'); await page.waitForTimeout(300);
  await page.fill('.modal [name="amount"]', '4321'); await page.fill('.modal [name="note"]', 'After the move');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(800);
  d = await docs();
  const newExp = Object.keys(d).filter(k=>k.startsWith('expenses/')).map(k=>d[k]).find(x=>x.amount===4321);
  ok(newExp && newExp.recordedByUid==='testadmin', 'new expense saved as its own record, tagged with who recorded it');
  ok(!('expenses' in d['farms/kenokip']), 'farm saves after the move never re-add money');
  // Delete → Trash (soft delete) → restore
  await page.evaluate(id=>{ const b=document.createElement('button'); b.dataset.action='delete-expense:'+id; document.body.appendChild(b); b.click(); b.remove(); }, newExp.id);
  await page.waitForTimeout(200); await page.click('#confirm-yes-btn'); await page.waitForTimeout(700);
  d = await docs();
  ok(d['expenses/'+newExp.id] && d['expenses/'+newExp.id].deletedAtMs, 'deleted expense is kept, marked deleted (not in the farm record)');
  ok(!(d['farms/kenokip'].trash||[]).some(t=>t.type==='expense'), 'farm record Trash holds no money');
  await act('nav:trash'); await page.waitForTimeout(400);
  ok((await panel()).includes('4,321') || (await panel()).includes('4321'), 'Trash lists the deleted expense');
  await act('restore-trash:money~expenses~'+newExp.id); await page.waitForTimeout(700);
  d = await docs();
  ok(d['expenses/'+newExp.id] && !d['expenses/'+newExp.id].deletedAtMs, 'restored from Trash');
  // Keep the cloud for the farmhand session
  const cloud = await page.evaluate(()=>JSON.stringify(window.__fakeDocs));
  console.log(errors.length ? 'JS ERRORS (owner): '+errors.join(' | ') : 'no JS errors (owner)');
  // ---- Farmhand on another device
  const fhCtx = await browser.newContext({ viewport:{width:390, height:844}, serviceWorkers:'block' });
  const fhPage = await fhCtx.newPage();
  // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
  await fhCtx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const fhErr = []; fhPage.on('pageerror', e => fhErr.push(e.message));
  await fhPage.addInitScript(c => { sessionStorage.setItem('__cloud', c); }, cloud);
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  await fhPage.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ?
    'window.__CLAIMS={role:"employee",jobTitle:"farmhand",name:"Kip"}; window.__UID="fh1"; var __all = JSON.parse(sessionStorage.getItem("__cloud"));' + seed + 'window.__SEED_STATE = __all["farms/kenokip"];' + fake + 'Object.keys(__all).forEach(function(k){ if(k!=="farms/kenokip") window.__fakeDocs[k]=__all[k]; });' : '' }));
  await fhPage.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await fhPage.waitForTimeout(1500);
  const p2 = await fhPage.$('#panel [data-action^="select-sector"]'); if(p2){ await p2.click(); await fhPage.waitForTimeout(400); }
  const q = await fhPage.evaluate(()=>window.__queries.filter(x=>x.path==='incomes'||x.path==='expenses'));
  ok(q.length>=2 && q.every(x=>x.filters.some(f=>f[0]==='recordedByUid' && f[2]==='fh1')), 'farmhand only asks for records they recorded');
  const fhState = await fhPage.evaluate(()=>JSON.parse(localStorage.getItem('coop-ledger-state')));
  ok((fhState.incomes||[]).length===0 && (fhState.expenses||[]).length===0, 'farmhand\'s device holds none of the farm\'s money');
  // Farmhand sells eggs
  await fhPage.evaluate(()=>{ const b=document.createElement('button'); b.dataset.action='open-add-eggloss'; document.body.appendChild(b); b.click(); b.remove(); });
  await fhPage.waitForTimeout(300);
  await fhPage.selectOption('.modal [name="reason"]', 'sold'); await fhPage.fill('.modal [name="count"]', '30'); await fhPage.fill('.modal [name="saleAmount"]', '600');
  await fhPage.click('.modal button[type="submit"]'); await fhPage.waitForTimeout(1000);
  const fd = await fhPage.evaluate(()=>window.__fakeDocs);
  const sale = Object.keys(fd).filter(k=>k.startsWith('incomes/')).map(k=>fd[k]).find(x=>x.amount===600 && x.recordedByUid==='fh1');
  ok(!!sale, 'farmhand\'s egg sale saved as a protected income record they own');
  ok(!('incomes' in fd['farms/kenokip']) && (fd['farms/kenokip'].eggLosses||[]).some(x=>x.count===30), 'egg sale stays in the farm record, money does not');
  console.log(fhErr.length ? 'JS ERRORS (farmhand): '+fhErr.join(' | ') : 'no JS errors (farmhand)');
  await browser.close();
})();
