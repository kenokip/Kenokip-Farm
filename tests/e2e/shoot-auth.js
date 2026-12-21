// Usage: node shoot-auth.js <outdir> <width> <height> [theme]
// Screenshots of the sign-in gate (landing, sign in, forgot) and the Finance PIN screen.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  const [outDir, w, h, theme] = process.argv.slice(2);
  fs.mkdirSync(outDir, {recursive:true});
  const browser = await chromium.launch();
  const fake = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8') + '\n' + fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const errors = [];
  async function open(init){
    const ctx = await browser.newContext({ viewport:{width:+w, height:+h}, deviceScaleFactor:1, serviceWorkers:'block', colorScheme: theme==='dark'?'dark':'light' });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push('pageerror: '+e.message));
    await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? fake : '/* stub */' }));
    await page.addInitScript(init);
    await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html');
    await page.waitForTimeout(900);
    return page;
  }
  const sfx = '-'+w+(theme==='dark'?'-dark':'');
  let p = await open(() => { try{ localStorage.clear(); localStorage.setItem('kf-sector-films','off'); }catch(e){} localStorage.setItem('kf-intro-mode','off'); window.__SIGNED_OUT = true; });
  await p.screenshot({ path: path.join(outDir, 'auth-landing'+sfx+'.png') });
  await p.evaluate(() => document.querySelector('[data-action="auth-gate-signin"]')?.click()); await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(outDir, 'auth-signin'+sfx+'.png') });
  await p.evaluate(() => document.querySelector('[data-action="auth-gate-forgot"]')?.click()); await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(outDir, 'auth-forgot'+sfx+'.png') });
  await p.context().close();
  p = await open(() => { try{ localStorage.clear(); localStorage.setItem('kf-sector-films','off'); }catch(e){} window.__fnResults = { getFinanceGuardStatus: {pinSet:true, pinLength:4, fingerprintEnrolled:true, locked:false} }; });
  const band = await p.$('#panel [data-action^="select-sector:poultry"]'); if(band){ await band.click(); await p.waitForTimeout(300); }
  await p.evaluate(() => document.querySelector('[data-action="nav:finance"]')?.click()); await p.waitForTimeout(700);
  await p.screenshot({ path: path.join(outDir, 'finance-pin'+sfx+'.png') });
  console.log('errors:', errors.length ? errors.join('\n') : 'none');
  await browser.close();
})();
