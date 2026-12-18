// Farm settings belong to the owner and co-admin: a farmhand's saves send
// the settings exactly as the cloud has them (so the database never refuses
// them), language and display currency are personal to each device, and
// the owner still sets the farm-wide defaults.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
async function boot(browser, who){
  const ctx = await browser.newContext({ viewport:{width:1280,height:850}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const pre = who==='fh1' ? 'window.__CLAIMS={role:"employee",jobTitle:"farmhand",name:"Kip"}; window.__UID="fh1";' : '';
  // The cloud copy lacks a default this app version fills in (the About text),
  // and has a farm-wide language and currency.
  const post = 'var __f = window.__fakeDocs["farms/kenokip"]; delete __f.settings.about; __f.settings.language = "en"; __f.settings.displayCurrency = "KES";'+
    'window.__fakeDocs["users/fh1"] = {role:"employee", jobTitle:"farmhand", name:"Kip", email:"kip@test.local"};';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? pre+seed+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(300); }
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const farm = () => page.evaluate(() => window.__fakeDocs['farms/kenokip']);
  return { page, errors, act, farm, ctx };
}
(async () => {
  const browser = await chromium.launch();
  const fh = await boot(browser, 'fh1'), p = fh.page;
  // Log eggs as a farmhand.
  await fh.act('open-add-egg'); await p.waitForTimeout(250);
  await p.fill('.modal [name="date"]', '2026-12-10'); await p.fill('.modal [name="eggs"]', '41');
  await p.click('.modal button[type="submit"]'); await p.waitForTimeout(900);
  let f = await fh.farm();
  ok(f.eggs.some(e => e.date==='2026-12-10' && e.total===41), 'farmhand\'s egg entry is saved');
  ok(!('about' in f.settings), 'the save did not write settings the farmhand may not change (app defaults stay local)');
  const w1 = await p.evaluate(() => window.__writes||0); await p.waitForTimeout(1500);
  ok((await p.evaluate(() => window.__writes||0)) === w1, 'no repeated saves afterwards');
  // Language: personal to this device.
  await fh.act('set-language:sw'); await p.waitForTimeout(500);
  f = await fh.farm();
  ok(f.settings.language === 'en', 'farmhand switching to Kiswahili does not change it for the team');
  ok(await p.evaluate(() => JSON.parse(localStorage.getItem('kenokip-device-prefs')||'{}').language === 'sw'), 'the choice is kept on the farmhand\'s device');
  // Display currency: personal too.
  await fh.act('nav:overview'); await p.waitForTimeout(300);
  await p.evaluate(() => { const s = document.querySelector('[data-change="display-currency"]'); s.value = 'USD'; s.dispatchEvent(new Event('change', {bubbles:true})); });
  await p.waitForTimeout(500);
  f = await fh.farm();
  ok(f.settings.displayCurrency === 'KES', 'farmhand changing the display currency does not change it for the team');
  ok(/\$/.test(await p.textContent('#panel')), 'amounts on the farmhand\'s screen show in US dollars');
  // Still able to save after the changes, and still not touching settings.
  await fh.act('open-add-egg'); await p.waitForTimeout(250);
  await p.fill('.modal [name="date"]', '2026-12-11'); await p.fill('.modal [name="eggs"]', '39');
  await p.click('.modal button[type="submit"]'); await p.waitForTimeout(900);
  f = await fh.farm();
  ok(f.eggs.some(e => e.date==='2026-12-11') && f.settings.language==='en' && f.settings.displayCurrency==='KES' && !('about' in f.settings), 'later saves keep the team settings as they were');
  console.log(fh.errors.length ? 'JS ERRORS (farmhand): '+fh.errors.join(' | ') : 'no JS errors (farmhand)');
  await fh.ctx.close();

  const ow = await boot(browser, 'owner'), q = ow.page;
  await ow.act('set-language:sw'); await q.waitForTimeout(700);
  ok((await ow.farm()).settings.language === 'sw', 'the owner sets the farm-wide language');
  await ow.act('set-language:en'); await q.waitForTimeout(700);
  console.log(ow.errors.length ? 'JS ERRORS (owner): '+ow.errors.join(' | ') : 'no JS errors (owner)');
  await browser.close();
})();
