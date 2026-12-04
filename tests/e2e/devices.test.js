// Every page at phone / tablet / laptop width, as owner and as farmhand:
// script errors and horizontal overflow (content wider than the screen).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const USERS = { 'users/testadmin':{role:'administrator', name:'Enock'}, 'users/fh1':{role:'employee', jobTitle:'farmhand', name:'Kip'}, 'users/sup1':{role:'employee', jobTitle:'supervisor', name:'Sue'} };
const SIZES = [['phone',390,844],['tablet',768,1024],['laptop',1280,800]];
const PAGES = ['overview','flock','eggs','sensors','livestock','crops','health','breeding','production','feed','inventory','customers','suppliers','income','expenses','finance','payroll','reports','mypay','team','directory','attendance','duties','leave','performance','messages','signoffs','about','careers','contact','settings','trash'];
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  let problems = 0, checked = 0;
  for(const who of ['owner','farmhand']){
    for(const [label,w,h] of SIZES){
      const ctx = await browser.newContext({ viewport:{width:w,height:h}, serviceWorkers:'block', hasTouch: label!=='laptop', isMobile: label==='phone' });
      const page = await ctx.newPage();
      // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
      await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      const pre = who==='farmhand' ? 'window.__CLAIMS={role:"employee",jobTitle:"farmhand",name:"Kip"}; window.__UID="fh1";' : '';
      const fake = pre+fs.readFileSync(path.join(__dirname,'seed.js'),'utf8')+fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8')+'var __u='+JSON.stringify(USERS)+'; Object.keys(__u).forEach(function(k){ window.__fakeDocs[k]=__u[k]; });';
      await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? fake : '' }));
      await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
      const pick = await page.$('#panel [data-action^="select-sector:poultry"]'); if(pick){ await pick.click(); await page.waitForTimeout(300); }
      let visited = 0;
      for(const s of PAGES){
        await page.evaluate(sec => { const b=document.createElement('button'); b.dataset.action='nav:'+sec; document.body.appendChild(b); b.click(); b.parentNode.removeChild(b); }, s);
        await page.waitForTimeout(250);
        const landed = await page.evaluate(() => document.getElementById('main-content').getAttribute('data-section'));
        if(landed!==s) continue;            // not allowed for this person: the app sends them elsewhere
        visited++;
        const nTabs = Math.max(1, (await page.$$('.card-tab')).length);
        for(let i=0;i<nTabs;i++){
          await page.evaluate(i => { const t = document.querySelectorAll('.card-tab')[i]; if(t) t.click(); }, i);
          await page.waitForTimeout(120);
          const ov = await page.evaluate(() => {
            const vw = document.documentElement.clientWidth, bad = [];
            document.querySelectorAll('#panel *, #topbar *').forEach(el => {
              if(el.closest('.table-wrap') || el.closest('.card-tabs') || el.closest('.chart') || el.closest('.chip-row')) return;
              const r = el.getBoundingClientRect();
              if(r.width && r.right > vw + 2 && getComputedStyle(el).position!=='fixed') bad.push(String(el.className||el.tagName).slice(0,40)+' (+'+Math.round(r.right-vw)+'px)');
            });
            return { pageOverflow: document.documentElement.scrollWidth - vw, bad: bad.slice(0,3) };
          });
          checked++;
          if(ov.pageOverflow > 2 || ov.bad.length){ problems++; console.log('OVERFLOW '+who+' '+label+' '+s+' tab'+i+': page +'+ov.pageOverflow+'px '+ov.bad.join(', ')); }
        }
      }
      if(errors.length){ problems++; console.log('ERRORS '+who+' '+label+': '+[...new Set(errors)].join(' | ')); }
      console.log(who+' '+label+': '+visited+' pages opened');
      await ctx.close();
    }
  }
  console.log(problems ? 'FAIL '+problems+' problem(s) in '+checked+' views' : 'PASS no script errors or sideways overflow in '+checked+' views');
  await browser.close();
})();
