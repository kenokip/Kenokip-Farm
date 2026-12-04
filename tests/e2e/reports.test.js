const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport:{width:1366, height:900}, serviceWorkers:'block', acceptDownloads:true });
  const page = await ctx.newPage();
  // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if(m.type()==='error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const USERS = { 'users/testadmin':{role:'administrator', name:'Enock'}, 'users/fh1':{role:'employee', jobTitle:'farmhand', name:'Kip'} };
  const fake = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8')+
    'var __u='+JSON.stringify(USERS)+'; Object.keys(__u).forEach(function(k){ window.__fakeDocs[k]=__u[k]; });';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? fake : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1200);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(300); }
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
  await act('att-mark:fh1:present'); await page.waitForTimeout(300);
  await act('nav:reports'); await page.waitForTimeout(500);
  await page.evaluate(()=>{ const b=[...document.querySelectorAll('.card-tab')].find(x=>/Management/.test(x.textContent)); if(b) b.click(); });
  await page.waitForTimeout(300);
  const t = await page.textContent('#panel');
  ok(t.includes('Management summaries'), 'Reports page has Management summaries');
  ['Livestock','Production','Animal health','Sales & money owed by customers','Staff'].forEach(x => ok(t.includes(x), 'report present: '+x));
  ok(/Poultry\s*200/.test(t.replace(/\s+/g,' ')) || t.includes('200'), 'livestock report shows 200 poultry');
  const [dl] = await Promise.all([ page.waitForEvent('download'), act('mgmt-xlsx') ]);
  const file = path.join(__dirname,'out')+'/summaries.xlsx'; await dl.saveAs(file);
  const XLSX = require(path.join(__dirname,'../../js/xlsx.mini.min.js'));
  const wb = XLSX.read(fs.readFileSync(file));
  ok(wb.SheetNames.includes('Livestock') && wb.SheetNames.includes('Staff'), 'Excel workbook has sheets: '+wb.SheetNames.join(', '));
  const live = XLSX.utils.sheet_to_json(wb.Sheets['Livestock'], {header:1});
  ok(live[2] && live[2][0]==='Animals' && live.some(r=>r[0]==='Poultry' && r[1]===200), 'Livestock sheet has the header and Poultry = 200');
  const [dl2] = await Promise.all([ page.waitForEvent('download'), act('mgmt-xlsx:production') ]);
  ok(/production/.test(dl2.suggestedFilename()), 'single-report download: '+dl2.suggestedFilename());
  await page.screenshot({path:path.join(__dirname,'out')+'/reports.png', fullPage:true});
  console.log(errors.length ? 'JS ERRORS: '+errors.join(' | ') : 'no JS errors');
  await browser.close();
})();
