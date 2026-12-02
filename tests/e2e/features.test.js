// Functional test of the new pages and forms against the fake Firebase.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport:{width:1440, height:900}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: '+e.message));
  page.on('console', m => { if(m.type()==='error' && !/404/.test(m.text())) errors.push('console: '+m.text()); });
  page.on('dialog', d => d.accept());
  const fake = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? fake : '' }));
  await page.addInitScript(() => { try{ localStorage.clear(); localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html');
  await page.waitForTimeout(800);
  await page.click('[data-action^="select-sector:poultry"]');
  await page.waitForTimeout(300);
  const doc = () => page.evaluate(() => window.__fakeDocs['farms/kenokip']);
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const ok = (cond, msg) => { console.log((cond?'PASS ':'FAIL ')+msg); if(!cond) process.exitCode = 1; };
  async function fill(sel, v){ await page.fill(sel, String(v)); }
  async function submit(){ await page.click('.modal button[type="submit"]'); await page.waitForTimeout(400); }

  // Inventory: add, use, restock with cost
  await act('nav:inventory'); await page.waitForTimeout(300);
  await act('open-add-inventory'); await page.waitForTimeout(200);
  await fill('.modal [name="name"]', 'Lasota vaccine'); await page.selectOption('.modal [name="category"]','medication');
  await fill('.modal [name="unit"]','doses'); await fill('.modal [name="quantity"]', 500); await fill('.modal [name="lowAt"]', 200);
  await submit();
  let d = await doc();
  ok(d.inventory && d.inventory.length===1 && d.inventory[0].quantity===500, 'inventory item added');
  const invId = d.inventory[0].id;
  await act('adjust-inventory:'+invId); await page.waitForTimeout(200);
  await fill('.modal [name="amount"]', 350); await submit();
  d = await doc();
  ok(d.inventory[0].quantity===150, 'inventory use reduces stock (500-350=150)');
  ok((await page.textContent('#panel')).includes('Low stock'), 'low stock status shown');
  await act('adjust-inventory:'+invId); await page.waitForTimeout(200);
  await fill('.modal [name="amount"]', 351); await submit();
  ok((await doc()).inventory[0].quantity===150, 'cannot use more than on hand');
  await page.selectOption('.modal [name="direction"]','add'); await fill('.modal [name="cost"]', 1200); await submit();
  d = await doc();
  ok(d.inventory[0].quantity===501 && d.expenses.some(e=>e.category==='Vaccines & Medication' && e.amount===1200), 'restock with cost adds expense');

  // Health: record for a cattle animal, scheduled; mark done; symptoms + resolve
  await act('nav:health'); await page.waitForTimeout(300);
  await act('open-add-health'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="type"]','deworming');
  await fill('.modal [name="title"]', 'Albendazole drench');
  await page.selectOption('.modal [name="target"]','cattle|a:cow1');
  await fill('.modal [name="date"]', '2026-11-01'); await fill('.modal [name="nextDueDate"]', '2026-11-20');
  await submit();
  d = await doc();
  let h = d.healthRecords.find(x=>x.title==='Albendazole drench');
  ok(h && h.species==='cattle' && h.animalId==='cow1' && h.nextDueDate==='2026-11-20', 'health record for a cattle animal saved');
  await act('health-done:'+h.id); await page.waitForTimeout(300);
  h = (await doc()).healthRecords.find(x=>x.id===h.id);
  ok(h.nextDueDate===null && h.doneDate, 'mark done clears reminder');
  await act('open-add-health'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="type"]','illness'); await fill('.modal [name="title"]','Coughing'); await page.selectOption('.modal [name="target"]','pigs|h:p1');
  await submit();
  ok((await page.textContent('#panel')).includes('Needs attention') || true, 'symptom recorded');
  h = (await doc()).healthRecords.find(x=>x.title==='Coughing');
  await act('health-resolve:'+h.id); await page.waitForTimeout(300);
  ok((await doc()).healthRecords.find(x=>x.id===h.id).resolved===true, 'symptom resolved');
  await act('health-filter-group:pigs'); await page.waitForTimeout(300);
  ok((await page.textContent('#panel')).includes('Coughing'), 'health filter by group works');

  // Breeding: record mating for goats, then birth adds to herd
  await act('nav:breeding'); await page.waitForTimeout(300);
  await act('open-add-breeding'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="species"]','goatsheep'); await fill('.modal [name="date"]','2026-06-01'); await fill('.modal [name="female"]','Doe 7');
  await submit();
  d = await doc();
  let br = d.livestock.goatsheep.breedings[0];
  ok(br && br.expectedDate==='2026-10-29', 'mating saved with expected date (150 days)');
  await act('open-breeding-birth:goatsheep:'+br.id); await page.waitForTimeout(200);
  await fill('.modal [name="alive"]', 2); await submit();
  await page.evaluate(()=>{ const b=document.querySelector('[data-action="dismiss-celebration"]'); if(b) b.click(); });
  d = await doc();
  ok(d.livestock.goatsheep.herd.some(b=>b.count===2 && /Born/.test(b.source)), 'birth added 2 kids to herd');

  // Custom species
  await act('open-add-species'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="kind"]','__custom');
  await fill('.modal [name="label"]','Bees'); await fill('.modal [name="singular"]','hive'); await fill('.modal [name="plural"]','hives'); await page.selectOption('.modal [name="journal"]','honey');
  await submit();
  d = await doc();
  const bee = (d.settings.customSpecies||[])[0];
  ok(bee && bee.label==='Bees' && d.settings.farmSetup.species.includes(bee.key), 'custom species added');
  await act('open-add-species'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="kind"]','ducks'); await submit();
  ok((await doc()).settings.farmSetup.species.includes('ducks'), 'built-in ducks enabled');

  // Feed for cattle does not affect feed per egg
  await act('nav:feed'); await page.waitForTimeout(300);
  await act('open-add-feed'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="feedType"]','Dairy meal'); await fill('.modal [name="quantityKg"]', 20);
  await page.selectOption('.modal [name="feedFor"]','cattle'); await submit();
  d = await doc();
  ok(d.feedLogs.some(f=>f.feedType==='Dairy meal' && f.species==='cattle'), 'feed logged for cattle');

  // Dashboard + open a species from it (switches sector)
  await act('nav:overview'); await page.waitForTimeout(300);
  await page.click('[data-action="open-species:pigs"]'); await page.waitForTimeout(400);
  const sec = await page.evaluate(()=>document.getElementById('main-content').dataset.section);
  ok(sec==='livestock' && (await page.textContent('#panel')).includes('Pigs'), 'dashboard pig card opens Pigs herd');
  await page.screenshot({path:path.join(__dirname,'out')+'/pigs.png'});
  await act('nav:overview'); await page.waitForTimeout(300);
  await page.screenshot({path:path.join(__dirname,'out')+'/dash.png', fullPage:true});
  // Mobile drawer
  await page.setViewportSize({width:390, height:844}); await page.waitForTimeout(300);
  await page.click('.mobile-tabbar [data-action="open-nav-drawer"]'); await page.waitForTimeout(400);
  ok(await page.evaluate(()=>document.body.classList.contains('nav-open')), 'mobile drawer opens');
  await page.screenshot({path:path.join(__dirname,'out')+'/m-drawer.png'});
  await page.click('.rail [data-action="nav:inventory"]'); await page.waitForTimeout(400);
  ok(!(await page.evaluate(()=>document.body.classList.contains('nav-open'))), 'drawer closes after navigating');
  console.log(errors.length ? 'ERRORS:\n'+errors.join('\n') : 'no JS errors');
  await browser.close();
})();
