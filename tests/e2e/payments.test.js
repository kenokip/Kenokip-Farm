// Pay a bank via M-Pesa (B2B from the Paybill) and card payment links
// (IntaSend hosted checkout): bank picker, PIN screen, editable bank list,
// card settings (rejects secret keys), links for a sale and an invoice.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport:{width:1366, height:900}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const pre = 'window.__fnResults = { getFinanceGuardStatus: {pinSet:true, pinLength:4, payoutPinSet:true, payoutPinLength:4},'+
    ' payBankViaMpesa: function(d){ return {ok:true, message:"Sent to Safaricom — test"}; },'+
    ' savePaymentSettings: function(d){ var k=d.publicKey||d.key||d.intasendPublicKey; window.__fakeDocs["meta/paymentSettings"] = {intasendPublicKey:k, cardMode:/_test_/.test(k)?"test":"live"}; window.__notifyDoc("meta/paymentSettings"); return {ok:true}; },'+
    ' createCardPaymentLink: function(d){ var id="cp"+(Object.keys(window.__fakeDocs).length); window.__fakeDocs["cardPayments/"+id] = Object.assign({}, d, {url:"https://sandbox.intasend.com/checkout/"+id, state:"PENDING", createdAtMs:Date.now()}); window.__notifyCol("cardPayments/"+id); return {url:"https://sandbox.intasend.com/checkout/"+id, id:id}; } };';
  const post = 'window.__fakeDocs["farms/kenokip"].incomes.push({id:"invOwed", date:"2026-11-20", category:"Egg Sales", amount:6000, customerName:"Hotel Baraka", paymentStatus:"owed", payments:[{date:"2026-11-25", amount:1500, method:"Cash"}]});'+
    'window.__fakeDocs["b2bPayments/KFB2B1"] = {paybill:"247247", account:"0123456789012", accountMasked:"••••9012", bankName:"Equity Bank", accountName:"Enock savings", amount:5000, status:"paid", receipt:"TAB12CD34", receiverName:"EQUITY BANK", charges:52, requestedAtMs:Date.now()-86400000};'+
    'window.__fakeDocs["bankPaybillSeen/247247"] = {paybill:"247247", name:"EQUITY BANK", lastAtMs:Date.now()-86400000};'+
    'window.__fakeDocs["bankPaybillSeen/522522"] = {paybill:"522522", name:"SOME OTHER CO", lastAtMs:Date.now()-86400000};';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? pre+seed+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(400); }
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const docs = () => page.evaluate(() => window.__fakeDocs);
  const args = name => page.evaluate(n => (window.__callArgs||[]).filter(c => c.name===n).map(c => c.data), name);
  const modal = () => page.textContent('.modal').catch(() => '');

  await act('nav:finance'); await page.waitForTimeout(500);
  for(const d of '4321') { await act('quickpin-key:'+d); }   // unlock the Finance portal
  await page.waitForTimeout(700);
  let txt = await page.textContent('body');
  ok(txt.includes('Pay a bank via M-Pesa'), 'Finance has "Pay a bank via M-Pesa"');
  ok(txt.includes('Bank payments via M-Pesa') && txt.includes('Card payments'), 'Finance shows the Bank payments and Card payments cards');

  // ---- Bank via M-Pesa ----
  await act('open-b2b-bank'); await page.waitForTimeout(400);
  const opts = await page.$$eval('.modal select[name="bank"] option', o => o.map(x => x.value));
  ok(opts.length === 23 && opts.includes('247247') && opts.includes('522522') && opts.includes('__other'), 'bank list has the 22 well-known banks plus "Another bank" ('+opts.length+')');
  ok((await modal()).includes('Paid before') && (await modal()).includes('Enock savings'), '"Paid before" chip shows the earlier Equity payment');
  ok(/Safaricom confirmed paybill 247247 as “EQUITY BANK”/.test(await modal()), 'Equity paybill shows Safaricom\'s confirmed name');
  await page.selectOption('.modal select[name="bank"]', '522522'); await page.waitForTimeout(200);
  ok(await page.$('#b2b-seen .b2b-warn'), 'a paybill whose Safaricom name doesn\'t match the bank is flagged');
  await page.selectOption('.modal select[name="bank"]', '__other'); await page.waitForTimeout(200);
  ok(!(await page.$eval('#b2b-other', e => e.hidden)), '"Another bank" shows paybill + name fields');
  await page.selectOption('.modal select[name="bank"]', '247247'); await page.waitForTimeout(200);
  ok(await page.$eval('#b2b-other', e => e.hidden), 'choosing a listed bank hides them again');
  await page.click('.modal [data-action^="b2b-use:"]'); await page.waitForTimeout(300);
  ok(await page.$eval('.modal [name="account"]', e => e.value) === '0123456789012', 'tapping "Paid before" fills the account');
  await page.fill('.modal [name="amount"]', '2500'); await page.fill('.modal [name="note"]', 'Savings');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(400);
  ok(await page.$('.quickpin-fullscreen') && /Pay Equity Bank via M-Pesa/.test(await page.textContent('.quickpin-title')), 'Continue opens the Payout PIN screen for Equity');
  ok(/••••9012/.test(await page.textContent('.quickpin-sub')) && /247247/.test(await page.textContent('.quickpin-sub')), 'PIN screen shows masked account and paybill');
  for(const d of '1234') { await act('revealpin-key:'+d); }
  await page.waitForTimeout(600);
  const b2b = (await args('payBankViaMpesa'))[0] || {};
  ok(b2b.pin==='1234' && b2b.paybill==='247247' && b2b.account==='0123456789012' && Number(b2b.amount)===2500 && /Equity/.test(b2b.bankName||''), 'payBankViaMpesa called with PIN, paybill, account and amount');
  ok(!(await page.$('.quickpin-fullscreen')), 'PIN screen closes after sending');

  // Bad input: too-short account, other paybill not numeric
  await act('open-b2b-bank'); await page.waitForTimeout(300);
  await page.selectOption('.modal select[name="bank"]', '__other'); await page.waitForTimeout(150);
  await page.fill('.modal [name="paybill"]', '12ab'); await page.fill('.modal [name="account"]', '12345'); await page.fill('.modal [name="amount"]', '100');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(300);
  ok(!(await page.$('.quickpin-fullscreen')), 'an invalid paybill number is refused before the PIN screen');

  // Edit bank list
  await act('open-bank-list'); await page.waitForTimeout(300);
  ok(await page.$('form[data-form="bank-list"]'), 'Edit bank list opens');
  await page.fill('.modal [name="bn22"]', 'Sidian Bank'); await page.fill('.modal [name="bp22"]', '111999');
  await page.fill('.modal [name="bn21"]', ''); // remove the last built-in bank
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(500);
  const bl = ((await docs())['farms/kenokip'].settings || {}).bankPaybills || [];
  ok(bl.length === 22 && bl.some(b => b.name==='Sidian Bank' && b.paybill==='111999'), 'bank list saved for everyone (one added, one removed)');
  await act('open-b2b-bank'); await page.waitForTimeout(300);
  ok((await page.$$eval('.modal select[name="bank"] option', o => o.map(x => x.textContent))).some(t => t.includes('Sidian Bank')), 'the edited list is used in the bank picker');
  await act('close-modal');

  // ---- Card payment links ----
  await act('open-card-link'); await page.waitForTimeout(300);
  ok(await page.$('form[data-form="card-settings"]'), 'no key yet → card settings open first');
  await page.fill('.modal [name="key"]', 'ISSecretKey_live_abcdefghijk'); await page.click('.modal button[type="submit"]'); await page.waitForTimeout(300);
  ok((await args('savePaymentSettings')).length === 0, 'a secret key is refused in the app (never sent)');
  await page.fill('.modal [name="key"]', 'ISPubKey_test_abcdef123456'); await page.click('.modal button[type="submit"]'); await page.waitForTimeout(500);
  ok((await args('savePaymentSettings')).length === 1, 'the publishable key is saved');
  await page.waitForTimeout(300);
  txt = await page.textContent('#panel');
  ok(txt.includes('Test mode') && txt.includes('New payment link'), 'Card payments card shows test mode and "New payment link"');
  await act('open-card-link'); await page.waitForTimeout(300);
  await page.fill('.modal [name="description"]', '10 trays of eggs'); await page.fill('.modal [name="customerName"]', 'Mama Njeri');
  await page.fill('.modal [name="amount"]', '4200'); await page.fill('.modal [name="phone"]', '0712345678');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(600);
  let cl = (await args('createCardPaymentLink'))[0] || {};
  ok(cl.purpose==='sale' && Number(cl.amount)===4200 && cl.customerName==='Mama Njeri' && cl.category, 'sale link requested with amount, customer and category');
  ok(/Payment link ready/.test(await modal()) && /sandbox\.intasend\.com\/checkout/.test(await page.$eval('#card-link-url', e => e.value)), 'share screen shows the IntaSend link');
  ok(await page.$('.modal a[href^="https://wa.me/"]'), 'share on WhatsApp offered');
  await page.screenshot({path:path.join(__dirname,'out')+'/card-link.png'});
  await act('close-modal'); await page.waitForTimeout(200);
  // Invoice
  await act('open-card-link'); await page.waitForTimeout(300);
  const inv = await page.$('.modal input[value="invoice"]');
  ok(inv && !(await inv.isDisabled()), 'unpaid invoices can be paid by card link');
  await inv.click(); await page.waitForTimeout(300);
  ok(await page.$('.modal select[name="incomeId"]'), 'choosing "An unpaid invoice" lists the invoices');
  const amt = await page.$eval('.modal [name="amount"]', e => e.value);
  ok(Number(amt) === 4500 && await page.$eval('.modal [name="customerName"]', e => e.value) === 'Hotel Baraka', 'invoice balance (4,500) and customer fill in');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(600);
  cl = (await args('createCardPaymentLink'))[1] || {};
  ok(cl.purpose==='invoice' && cl.incomeId && Number(cl.amount)===Number(amt), 'invoice link requested for that invoice');
  await act('close-modal'); await page.waitForTimeout(400);
  ok((await page.textContent('#panel')).includes('Mama Njeri'), 'new link listed under Card payments');
  await page.screenshot({path:path.join(__dirname,'out')+'/payments-finance.png', fullPage:true});
  console.log(errors.length ? 'JS ERRORS: '+errors.join(' | ') : 'no JS errors');
  if(errors.length) process.exitCode = 1;
  await browser.close();
})();
