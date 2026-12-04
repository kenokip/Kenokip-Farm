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
  const panel = () => page.textContent('#panel');
  // Supplier
  await act('nav:suppliers'); await page.waitForTimeout(400);
  ok((await panel()).includes('Supplier directory'), 'Suppliers & Purchases page opens');
  await act('open-add-supplier'); await page.waitForTimeout(200);
  await fill('.modal [name="name"]','Eldoret Agrovet'); await fill('.modal [name="supplies"]','Layer mash, vaccines'); await fill('.modal [name="phone"]','0711000111');
  await submit();
  let d = await doc(); const sup = d.suppliers.find(x=>x.name==='Eldoret Agrovet');
  ok(!!sup, 'supplier saved');
  await act('open-add-supplier'); await page.waitForTimeout(200); await fill('.modal [name="name"]','eldoret agrovet'); await submit();
  ok((await page.textContent('#toast-root')).includes('already exists'), 'duplicate supplier name refused');
  await act('close-modal');
  // Purchase on credit from supplier
  await act('open-supplier-purchase:'+sup.id); await page.waitForTimeout(200);
  ok((await page.inputValue('.modal [name="supplierId"]'))===sup.id, 'purchase form pre-selects the supplier');
  await page.selectOption('.modal [name="category"]','Feed'); await fill('.modal [name="amount"]', 12000);
  await page.selectOption('.modal [name="paymentStatus"]','part'); await page.waitForTimeout(100);
  ok(await page.isVisible('.modal [name="paidNow"]'), '"Paid now" appears for part payment');
  await fill('.modal [name="paidNow"]', 15000); await submit();
  ok((await page.textContent('#toast-root')).includes('less than the amount'), 'paid-now above the amount refused');
  await fill('.modal [name="date"]', '2026-11-01'); await fill('.modal [name="paidNow"]', 5000); await fill('.modal [name="dueDate"]', '2026-11-20'); await fill('.modal [name="note"]', '10 bags layer mash'); await submit();
  d = await doc(); const exp = d.expenses.find(x=>x.note==='10 bags layer mash');
  ok(exp && exp.supplierId===sup.id && exp.paymentStatus==='owed' && exp.payments.length===1 && exp.payments[0].amount===5000, 'credit purchase saved with first payment');
  await act('open-supplier:'+sup.id); await page.waitForTimeout(300);
  ok((await panel()).includes('7,000') && (await panel()).includes('Overdue'), 'supplier profile shows KSh 7,000 owed and overdue');
  // Pay the rest
  await act('open-money-payment:expense:'+exp.id); await page.waitForTimeout(200);
  await fill('.modal [name="amount"]', 9000); await submit();
  ok((await page.textContent('#toast-root')).includes('still due'), 'overpayment refused');
  await fill('.modal [name="amount"]', 7000); await page.selectOption('.modal [name="method"]','M-Pesa'); await fill('.modal [name="note"]','QKX123'); await submit();
  d = await doc();
  const exp2 = d.expenses.find(x=>x.id===exp.id);
  ok(exp2.payments.length===2 && exp2.payments.reduce((a,p)=>a+p.amount,0)===12000, 'balance paid off with a second payment');
  ok((await page.textContent('#toast-root')).includes('Paid in full'), '"Paid in full" confirmed');
  // Credit sale to a customer → invoice
  await act('nav:income'); await page.waitForTimeout(400);
  await act('open-add-income'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="customerId"]','c1'); await fill('.modal [name="amount"]', 8400); await fill('.modal [name="note"]','14 trays to hotel');
  await page.selectOption('.modal [name="paymentStatus"]','owed'); await fill('.modal [name="dueDate"]','2026-12-30'); await submit();
  d = await doc(); const inc = d.incomes.find(x=>x.note==='14 trays to hotel');
  ok(inc && inc.customerId==='c1' && inc.paymentStatus==='owed' && inc.dueDate==='2026-12-30', 'credit sale saved for Mama Njeri');
  ok((await panel()).includes('Owed to you'), 'Income page lists what customers owe');
  await act('open-invoice:'+inc.id); await page.waitForTimeout(400);
  const invText = await page.textContent('.modal');
  d = await doc(); const inc2 = d.incomes.find(x=>x.id===inc.id);
  ok(/^INV-\d{4}-0001$/.test(inc2.invoiceNo) && invText.includes(inc2.invoiceNo) && invText.includes('Mama Njeri') && invText.includes('Balance due'), 'invoice numbered '+inc2.invoiceNo+' with customer and balance due');
  await page.screenshot({path:path.join(__dirname,'out')+'/invoice.png'});
  await act('close-modal');
  await act('nav:customers'); await page.waitForTimeout(300);
  ok((await panel()).includes('Still owes') && (await panel()).includes('8,400'), 'Customers page shows Mama Njeri still owes KSh 8,400');
  await act('nav:overview'); await page.waitForTimeout(400);
  ok((await panel()).includes('Outstanding payments') && (await panel()).includes('Owed to you'), 'dashboard shows outstanding payments');
  await page.screenshot({path:path.join(__dirname,'out')+'/dashboard.png', fullPage:true});
  await act('nav:suppliers'); await page.waitForTimeout(300); await act('close-supplier'); await page.waitForTimeout(300);
  await page.screenshot({path:path.join(__dirname,'out')+'/suppliers.png', fullPage:true});
  console.log(errors.length ? 'JS ERRORS: '+errors.join(' | ') : 'no JS errors');
  await browser.close();
})();
