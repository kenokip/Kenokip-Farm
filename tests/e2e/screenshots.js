// Usage: node shoot.js <outdir> <width> <height> [section ...]
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const H = __dirname;
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const [outDir, w, h, ...sections] = process.argv.slice(2);
  fs.mkdirSync(outDir, {recursive:true});
  const browser = await chromium.launch();
  // SHOT_THEME=dark takes the pictures in dark mode; SHOT_FULL=0 captures only the first screen.
  const ctx = await browser.newContext({ viewport:{width:+w, height:+h}, deviceScaleFactor:1, serviceWorkers:'block', colorScheme: process.env.SHOT_THEME==='dark' ? 'dark' : 'light' });
  const page = await ctx.newPage();
  // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: '+e.message));
  page.on('console', m => { if(m.type()==='error') errors.push('console: '+m.text()); });
  const fake = fs.readFileSync(path.join(H,'seed.js'),'utf8') + '\n' + fs.readFileSync(path.join(H,'fake-firebase.js'),'utf8');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? fake : '/* stub */' }));
  await page.addInitScript(() => { try{ localStorage.clear(); localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html');
  await page.waitForTimeout(800);
  // Pick a sector if the chooser is showing
  const band = await page.$('#panel [data-action^="select-sector:poultry"]');
  if(band){ await band.click(); await page.waitForTimeout(300); }
  for(const s of (sections.length?sections:['overview'])){
    await page.evaluate(sec => { const b = document.querySelector('[data-action="nav:'+sec+'"]'); if(b) b.click(); else window.__navMissing = sec; }, s);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outDir, s+'-'+w+(process.env.SHOT_THEME==='dark'?'-dark':'')+'.png'), fullPage: process.env.SHOT_FULL!=='0' });
  }
  fs.writeFileSync(path.join(outDir,'errors-'+w+'.txt'), errors.join('\n'));
  console.log('errors:', errors.length ? errors.join('\n') : 'none');
  await browser.close();
})();
