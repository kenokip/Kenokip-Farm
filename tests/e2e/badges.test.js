// Staff ID badges: Team → Print ID badges, choose people, badges made with
// staff numbers, QR codes, the farm's mission and vision on the back.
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
  const pre = 'window.__fnResults = { issueStaffBadges: function(d){ return { badges: d.uids.map(function(u, i){ return { uid:u, no:i+1, staffNo:"KF-EMP-00"+(i+1), token:"tok_abcdefghijklmnopqrstu"+i, issuedAtMs:Date.now() }; }) }; } };';
  const post = 'Object.assign(window.__fakeDocs, {'+
    '"users/testadmin":{role:"administrator", name:"Enock Kiplangat", email:"admin@test.local"},'+
    '"users/fh1":{role:"employee", jobTitle:"farmhand", name:"Kip Langat", email:"kip@test.local"},'+
    '"users/sup1":{role:"employee", jobTitle:"supervisor", name:"Sue Chebet", email:"sue@test.local"},'+
    '"users/old1":{role:"employee", jobTitle:"farmhand", name:"Old Worker", email:"old@test.local", disabled:true}});';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? pre+seed+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  await act('nav:team'); await page.waitForTimeout(600);
  ok(await page.$('[data-action="open-badges"]'), 'Team has "Print ID badges"');
  await act('open-badges'); await page.waitForTimeout(600);
  const boxes = await page.$$eval('.modal input[name="u"]', els => els.map(e => e.value));
  ok(boxes.length === 3 && !boxes.includes('old1'), 'active team members listed, disabled ones left out ('+boxes.length+')');
  ok(await page.$eval('.modal [name="emergency"]', e => e.value) === '0706 801820', 'emergency number defaults to 0706 801820');
  await page.click('.modal input[value="sup1"]'); // untick one
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(900);
  const call = await page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='issueStaffBadges').map(c => c.data)[0]);
  ok(call && call.uids.length === 2 && !call.uids.includes('sup1') && call.reissue === false, 'issueStaffBadges asked for the ticked people only');
  const txt = await page.textContent('.modal');
  ok(/2 badges ready/.test(txt), 'ready screen shows 2 badges');
  ok(await page.$$eval('.modal .kb-front', e => e.length) === 2 && await page.$$eval('.modal .kb-back', e => e.length) === 2, 'front and back for each');
  ok(/KF-EMP-001/.test(txt) && /KF-EMP-002/.test(txt), 'employee IDs printed');
  ok(await page.$$eval('.modal .kb-qr svg path', e => e.length) === 2, 'QR code on each front');
  ok(/OUR MISSION/.test(txt) && /OUR VISION/.test(txt) && /transparent, well-organized poultry operation/.test(txt), 'mission and vision on the back');
  ok(/EMERGENCY/.test(txt) && /0706 801820/.test(txt), 'emergency number on the badge');
  ok(/Authorised by Enock Kiplangat/.test(txt), 'authorised by the administrator');
  await page.screenshot({path: path.join(__dirname,'out','badges-ready.png')});
  // Print sheet goes to the print area
  await page.evaluate(() => { window.print = () => { window.__printed = true; }; });
  await act('print-badges'); await page.waitForTimeout(800);
  ok(await page.evaluate(() => window.__printed === true && document.querySelectorAll('#receipt-print-area .kb-front').length === 2), 'Print puts the badge sheet in the print area');
  // Real-size render of one pair for a visual check
  await page.evaluate(() => { const a = document.getElementById('receipt-print-area'); a.style.left = '0'; a.style.zIndex = 99999; a.style.background = '#fff'; a.style.position = 'fixed'; });
  const pair = await page.$('#receipt-print-area .kb-pair');
  await pair.screenshot({path: path.join(__dirname,'out','badge-pair.png'), scale:'device'});
  console.log(errors.length ? 'JS ERRORS: '+errors.join(' | ') : 'no JS errors');
  if(errors.length) process.exitCode = 1;
  await browser.close();
})();
