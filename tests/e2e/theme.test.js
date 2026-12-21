// Light / dark appearance: Settings → Appearance and the sidebar switch save
// the choice on this device, it survives a reload, and it is applied before
// the first paint (no flash of the wrong theme).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport:{width:1366, height:900}, serviceWorkers:'block', colorScheme:'light' });
  const page = await ctx.newPage();
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); localStorage.setItem('kf-intro-mode','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? seed+fake : '' }));
  const url = (process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html';
  await page.goto(url); await page.waitForTimeout(1300);
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const openAppearance = async () => { await act('nav:settings'); await page.waitForTimeout(600);
    const t = await page.$('.card-tab:has-text("Appearance")'); if(t){ await t.click(); await page.waitForTimeout(400); } };
  const theme = () => page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const pref = () => page.evaluate(() => { try{ return (JSON.parse(localStorage.getItem('kenokip-device-prefs')||'{}')).theme || null; }catch(e){ return 'bad'; } });

  ok(await theme() === null && await pref() === null, 'default follows the system setting');
  const lightBg = await bg();

  await openAppearance();
  ok(await page.$$eval('.theme-opt', e => e.length) === 3, 'Settings shows the Appearance card with 3 choices');
  ok(await page.$eval('[data-action="set-theme:system"]', e => e.getAttribute('aria-pressed')) === 'true', '"System" is marked as chosen');

  await page.click('[data-action="set-theme:dark"]'); await page.waitForTimeout(400);
  ok(await theme() === 'dark' && await pref() === 'dark', 'choosing Dark saves it on this device');
  ok(await bg() !== lightBg, 'page colours change to dark');
  ok(await page.$eval('[data-action="set-theme:dark"]', e => e.getAttribute('aria-pressed')) === 'true', '"Dark" is marked as chosen');

  // Applied before the app script runs: check on DOMContentLoaded of a reload.
  await page.reload({ waitUntil:'domcontentloaded' });
  ok(await theme() === 'dark', 'dark is applied before first paint after a reload');
  await page.waitForTimeout(1300);

  await page.click('.rail-theme'); await page.waitForTimeout(400);
  ok(await theme() === 'light' && await pref() === 'light', 'sidebar switch flips to Light and saves it');

  await openAppearance();
  await page.click('[data-action="set-theme:system"]'); await page.waitForTimeout(400);
  ok(await theme() === null && await pref() === null, '"System" clears the saved choice');
  const other = await page.evaluate(() => JSON.parse(localStorage.getItem('kenokip-device-prefs')||'{}'));
  ok(!('theme' in other) || other.theme == null, 'other device settings left as they were');

  ok(errors.length === 0, 'no page errors'+(errors.length?': '+errors.join(' | '):''));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
