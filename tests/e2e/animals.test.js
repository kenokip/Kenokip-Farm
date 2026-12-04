const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport:{width:1366, height:900}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if(m.type()==='error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const fake = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? fake : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1200);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(300); }
  const doc = () => page.evaluate(() => window.__fakeDocs['farms/kenokip']);
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
  const fill = (sel, v) => page.fill(sel, String(v));
  const submit = async () => { await page.click('.modal button[type="submit"]'); await page.waitForTimeout(700); };
  const shot = n => page.screenshot({path:path.join(__dirname,'out')+'/'+n+'.png', fullPage:true});

  // Register a goat with weight and purchase price
  await act('open-species:goatsheep'); await page.waitForTimeout(400);
  ok((await page.textContent('#panel')).includes('register'), 'goats & sheep open on the animal register');
  await act('open-add-animal:goatsheep'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="kind"]','goat'); await page.selectOption('.modal [name="sex"]','female');
  await fill('.modal [name="name"]','Neema'); await fill('.modal [name="breed"]','Galla'); await fill('.modal [name="dob"]','2025-03-10');
  await page.selectOption('.modal [name="purpose"]','Dairy'); await fill('.modal [name="acquisitionCost"]', 6500); await fill('.modal [name="weightKg"]', 31.5);
  await submit();
  let d = await doc();
  let neema = d.livestock.goatsheep.animals.find(a=>a.name==='Neema');
  ok(neema && neema.tag==='GS-0001' && neema.weights.length===1, 'goat registered with auto tag GS-0001 and first weight');
  ok(d.expenses.some(e=>e.id===neema.linkedAcqExpenseId && e.amount===6500 && e.category==='Livestock Purchase'), 'purchase price added to Expenses');
  ok((await page.textContent('#panel')).includes('Weight & growth'), 'profile opens after registering');
  // Duplicate tag rejected
  await act('open-add-animal:goatsheep'); await page.waitForTimeout(200);
  await fill('.modal [name="tag"]','gs-0001'); await submit();
  ok((await page.textContent('#animal-form-error')).includes('already used'), 'duplicate tag refused');
  await page.selectOption('.modal [name="sex"]','male'); await fill('.modal [name="tag"]','BUCK-1'); await fill('.modal [name="name"]','Simba'); await submit();
  // Weight records and growth
  await act('open-animal:goatsheep:'+neema.id); await page.waitForTimeout(300);
  await act('open-animal-weight:goatsheep:'+neema.id); await page.waitForTimeout(200);
  await fill('.modal [name="date"]', '2026-12-01'); await fill('.modal [name="kg"]', 34); await submit();
  d = await doc(); neema = d.livestock.goatsheep.animals.find(a=>a.id===neema.id);
  ok(neema.weights.length===2, 'second weight saved');
  ok((await page.textContent('#panel')).includes('g a day'), 'growth rate shown');
  // Health record pre-filled for this animal
  await act('open-animal-health:goatsheep:'+neema.id); await page.waitForTimeout(200);
  ok((await page.inputValue('.modal [name="target"]'))==='goatsheep|a:'+neema.id, 'health form pre-selects this goat');
  await fill('.modal [name="title"]','PPR vaccine'); await submit();
  ok((await page.textContent('#panel')).includes('PPR vaccine'), 'health record shows on the goat profile');
  // Mating with registered animals, birth registered individually
  await act('open-add-breeding-for:goatsheep:'+neema.id); await page.waitForTimeout(200);
  ok((await page.inputValue('.modal [name="femaleRef"]')).endsWith(neema.id), 'mating form pre-selects Neema');
  const buck = (await doc()).livestock.goatsheep.animals.find(a=>a.name==='Simba');
  await page.selectOption('.modal [name="maleRef"]', 'goatsheep~'+buck.id);
  await fill('.modal [name="date"]','2026-06-20'); await submit();
  d = await doc();
  const br = d.livestock.goatsheep.breedings.find(b=>b.femaleId===neema.id);
  ok(br && br.maleId===buck.id && br.expectedDate==='2026-11-17', 'mating linked to both animals with due date');
  await act('open-breeding-birth:goatsheep:'+br.id); await page.waitForTimeout(200);
  await fill('.modal [name="alive"]', 2); await submit();
  await page.evaluate(()=>{ const b=document.querySelector('[data-action="dismiss-celebration"]'); if(b) b.click(); });
  d = await doc();
  const kids = d.livestock.goatsheep.animals.filter(a=>a.damId===neema.id);
  ok(kids.length===2 && kids.every(k=>/^GS-\d{4}$/.test(k.tag) && k.source==='born'), 'twin kids registered individually with tags and mother');
  await act('open-animal:goatsheep:'+neema.id); await page.waitForTimeout(300);
  ok((await page.textContent('#panel')).includes('Offspring registered (2)'), 'offspring listed on mother profile');
  await shot('goat-profile');
  // Sale with price → Income; restore removes it
  await act('open-animal-exit:goatsheep:'+buck.id); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="reason"]','sold'); await fill('.modal [name="saleAmount"]', 9000); await fill('.modal [name="buyer"]','Kiprop'); await submit();
  d = await doc(); let b2 = d.livestock.goatsheep.animals.find(a=>a.id===buck.id);
  ok(b2.status==='sold' && d.incomes.some(i=>i.id===b2.exit.linkedIncomeId && i.amount===9000), 'sale recorded and added to Income');
  await act('animal-restore:goatsheep:'+buck.id); await page.waitForTimeout(200); await page.click('.modal button.primary, .modal .btn.danger'); await page.waitForTimeout(500);
  d = await doc(); b2 = d.livestock.goatsheep.animals.find(a=>a.id===buck.id);
  ok(b2.status==='active' && !d.incomes.some(i=>i.amount===9000 && /Simba|BUCK/.test(i.note||'')), 'undo sale removes the Income row');
  // Register page filters
  await act('view-select:livestock:goatsheep-animals'); await page.waitForTimeout(300);
  await page.selectOption('[data-change="animal-filter:goatsheep:sex"]','male'); await page.waitForTimeout(300);
  const rowsMale = await page.$$eval('#panel tbody tr', r=>r.length);
  ok(rowsMale===1, 'sex filter shows only males');
  await shot('goat-register');
  // Horses: species-specific fields
  await page.evaluate(()=>window.__externalEdit('farms/kenokip', d=>{ d.settings.farmSetup.species.push('horses'); }));
  await page.waitForTimeout(300);
  await act('open-add-animal:horses'); await page.waitForTimeout(200);
  ok(!!(await page.$('.modal [name="registration"]')) && !(await page.$('.modal [name="kind"]')), 'horse form asks for registration, not goat/sheep kind');
  await act('close-modal');
  // Milk breakdown
  await act('open-species-view:cattle:cattle-journal'); await page.waitForTimeout(400);
  await act('open-add-livestock-journal:cattle'); await page.waitForTimeout(200);
  await fill('.modal [name="date"]','2026-12-01'); await fill('.modal [name="quantity"]', 40);
  await fill('.modal [name="soldL"]', 30); await fill('.modal [name="homeL"]', 6); await fill('.modal [name="calvesL"]', 8);
  await submit();
  ok((await page.textContent('#toast-root')).includes('more than'), 'uses adding up to more than milked are refused');
  await fill('.modal [name="calvesL"]', 4);
  await page.fill('.modal [name="pricePerL"]', '55'); await submit();
  d = await doc();
  const mj = d.livestock.cattle.journal.find(j=>j.date==='2026-12-01' && j.quantity===40 && /^lvj_/.test(j.id));
  ok(mj && mj.soldL===30 && mj.homeL===6 && mj.calvesL===4, 'milk split saved');
  ok(d.incomes.some(i=>i.id===mj.linkedIncomeId && i.amount===1650 && i.category==='Milk Sales'), '30 L × 55 = KSh 1,650 added to Milk Sales');
  ok((await page.textContent('#panel')).includes('where it went'), 'milk breakdown card shown');
  await shot('milk');
  await act('delete-livestock-journal:cattle:'+mj.id); await page.waitForTimeout(200);
  await page.click('.modal .btn.danger, .modal button.primary'); await page.waitForTimeout(500);
  d = await doc();
  ok(!d.incomes.some(i=>i.id===mj.linkedIncomeId), 'deleting the milk entry removes its Income row');
  // Dashboard totals include registered goats
  await act('nav:overview'); await page.waitForTimeout(400);
  console.log(errors.length ? 'JS ERRORS: '+errors.join(' | ') : 'no JS errors');
  await browser.close();
})();
