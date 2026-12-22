// Sector workspaces: the Whole farm menu lists the sectors; entering one
// opens its own dashboard, menu and figures; pages open in the right
// workspace; targets and dashboard choices save; phones get matching tabs.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
const USERS = { 'users/testadmin':{role:'administrator', name:'Enock', email:'admin@test.local'}, 'users/fh1':{role:'employee', jobTitle:'farmhand', name:'Kip', email:'kip@test.local'} };
async function boot(browser, who){
  const ctx = await browser.newContext({ viewport: who==='fh1'?{width:390,height:844}:{width:1366,height:900}, serviceWorkers:'block' });
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const pre = who==='fh1' ? 'window.__CLAIMS={role:"employee",jobTitle:"farmhand",name:"Kip"}; window.__UID="fh1";' : '';
  const post = 'var __extra = '+JSON.stringify(USERS)+'; Object.keys(__extra).forEach(function(k){ window.__fakeDocs[k]=__extra[k]; });';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? pre+seed+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  return {page, errors, act, ctx};
}
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  const o = await boot(browser, 'owner'), p = o.page;
  const rail = () => p.textContent('#rail'), section = () => p.evaluate(() => document.getElementById('main-content').getAttribute('data-section'));
  let r = await rail();
  ok(r.includes('Livestock Operations') && r.includes('Poultry') && r.includes('Dairy Cattle') && r.includes('Farm Management'), 'Whole farm menu lists the sectors and farm-wide pages');
  ok(!r.includes('Flock & batches') && !r.includes('Egg production') && r.includes('Animal Health') && r.includes('Reports'), 'Whole farm menu hides sector-only pages, keeps shared ones');
  await p.click('#panel .dash-sector[data-action="select-sector:poultry"]'); await p.waitForTimeout(500);
  ok(await section()==='sector', 'choosing Poultry opens the Poultry dashboard');
  r = await rail(); const txt = await p.textContent('#panel');
  ok(r.includes('Poultry dashboard') && r.includes('Flock & batches') && r.includes('Egg production') && r.includes('Whole farm') && !/Dairy Cattle|Goats/.test(r), 'Poultry menu shows only poultry pages plus shared ones');
  ok(txt.includes("Here's your poultry production overview") && txt.includes('Birds on the farm') && txt.includes('Eggs today') && txt.includes('Hatching'), 'Poultry dashboard: greeting and poultry figures');
  await p.waitForTimeout(1000); // headline figures count up to their value the first time a page opens
  const birds = await p.evaluate(() => { const k=[...document.querySelectorAll('.kpi')].find(x=>x.textContent.includes('Birds on the farm')); return k && k.querySelector('.kpi-value').textContent; });
  const pop = await p.evaluate(() => (window.__fakeDocs['farms/kenokip'].flock||[]).reduce((a,b)=>a+b.count-(b.removals||[]).filter(r=>r.reason!=='resexed').reduce((x,y)=>x+y.count,0),0));
  ok(birds && Number(birds.replace(/,/g,''))===pop, 'bird count matches the flock records ('+birds+')');
  ok(await p.$('.crumbs') && (await p.textContent('.page-nav-controls')).includes('Poultry'), 'breadcrumb shows the sector');
  await p.screenshot({path:path.join(__dirname,'out')+'/sector-poultry.png', fullPage:true});
  await o.act('nav:eggs'); await p.waitForTimeout(300);
  ok((await p.textContent('.page-nav-controls')).includes('Egg production'), 'breadcrumb: Whole farm › Poultry › Egg production');
  await o.act('nav:sector'); await p.waitForTimeout(300);
  ok((await p.textContent('#panel')).includes('Continue where you left off'), 'sector remembers the last page');
  // Targets
  await o.act('sector-targets'); await p.waitForTimeout(200);
  await p.fill('.modal [name="daily"]', '50'); await p.fill('.modal [name="herd"]', '1000'); await p.click('.modal button[type="submit"]'); await p.waitForTimeout(500);
  const tg = await p.evaluate(() => (window.__fakeDocs['farms/kenokip'].settings.sectorTargets||{}).poultry);
  ok(tg && tg.daily===50 && tg.herd===1000, 'poultry targets saved (50 eggs a day, 1,000 birds)');
  ok((await p.textContent('#panel')).includes('of 1,000'), 'targets card shows progress');
  // Customise
  await o.act('sector-customize'); await p.waitForTimeout(200);
  await p.uncheck('.modal [name="show_activity"]'); await p.click('.modal button[type="submit"]'); await p.waitForTimeout(300);
  ok(!(await p.textContent('#panel')).includes('Recent activity'), 'customise hides a card');
  // Switch to cattle
  await o.act('switch-sector'); await p.waitForTimeout(200);
  ok(await p.$('.modal .dash-sector[data-action="sector-all"]'), 'switch sector shows Whole farm and the sectors');
  await p.click('.modal .dash-sector[data-action="select-sector:livestock-cattle"]'); await p.waitForTimeout(500);
  r = await rail(); const ct = await p.textContent('#panel');
  ok(await section()==='sector' && r.includes('Dairy Cattle dashboard') && !r.includes('Flock & batches'), 'Dairy Cattle workspace with its own menu');
  ok(ct.includes('Milk today') && ct.includes('In calf') && !ct.includes('Birds on the farm'), 'cattle dashboard shows cattle figures only');
  await o.act('nav:health'); await p.waitForTimeout(300);
  ok(await p.evaluate(() => { const s = document.querySelector('[data-change="health-filter:group"]'); return !s || s.value==='cattle'; }), 'Animal Health opens filtered to cattle');
  // Back to whole farm; a poultry page opens the poultry workspace
  await o.act('sector-all'); await p.waitForTimeout(300);
  ok(await section()==='overview' && (await rail()).includes('Livestock Operations'), 'Whole farm returns the main menu');
  await o.act('nav:eggs'); await p.waitForTimeout(300);
  ok((await rail()).includes('Poultry dashboard'), 'opening Eggs from the Whole farm enters the Poultry workspace');
  await o.act('open-notices'); await p.waitForTimeout(300);
  ok(await p.$('.modal') !== null, 'notifications open');
  await o.act('close-modal');
  console.log(o.errors.length ? 'JS ERRORS (owner): '+o.errors.join(' | ') : 'no JS errors (owner)');
  await o.ctx.close();
  // Farmhand on a phone
  const f = await boot(browser, 'fh1'), q = f.page;
  const tabs = () => q.evaluate(() => [...document.querySelectorAll('#mobile-tabbar .mobile-tab-label')].map(x=>x.textContent).join(','));
  ok(/Poultry/.test(await tabs()), 'phone tabs offer the sectors on the Whole farm ('+(await tabs())+')');
  await q.click('#mobile-tabbar [data-action="select-sector:poultry"]'); await q.waitForTimeout(500);
  ok((await tabs()).startsWith('Farm,Poultry') && (await tabs()).includes('Eggs'), 'inside Poultry the tabs are Farm, Poultry and its pages ('+(await tabs())+')');
  ok(!(await q.textContent('#panel')).includes('Sales this'), 'farmhand sees no money on the sector dashboard');
  const ov = await q.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok(ov<=0, 'no sideways scrolling on the phone');
  await q.screenshot({path:path.join(__dirname,'out')+'/sector-phone.png', fullPage:true});
  console.log(f.errors.length ? 'JS ERRORS (farmhand): '+f.errors.join(' | ') : 'no JS errors (farmhand)');
  await browser.close();
})();
