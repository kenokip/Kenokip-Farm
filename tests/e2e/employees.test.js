const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
const USERS = { 'users/testadmin':{role:'administrator', name:'Enock', email:'admin@test.local'}, 'users/fh1':{role:'employee', jobTitle:'farmhand', name:'Kip', email:'kip@test.local'}, 'users/sup1':{role:'employee', jobTitle:'supervisor', name:'Sue', email:'sue@test.local'} };
async function boot(browser, who, cloud){
  const ctx = await browser.newContext({ viewport: who==='fh1'?{width:390,height:844}:{width:1366,height:900}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  // Sector films (see js/welcome-intro.js) are covered by their own checks; off here so these tests open sectors at once.
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if(m.type()==='error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const pre = who==='fh1' ? 'window.__CLAIMS={role:"employee",jobTitle:"farmhand",name:"Kip"}; window.__UID="fh1";' : '';
  const post = 'var __extra = '+JSON.stringify(Object.assign({}, USERS, cloud||{}))+'; Object.keys(__extra).forEach(function(k){ if(k!=="farms/kenokip") window.__fakeDocs[k]=__extra[k]; });';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? pre+seed+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(400); }
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  return {page, errors, act};
}
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  let {page, errors, act} = await boot(browser, 'owner');
  const docs = () => page.evaluate(() => window.__fakeDocs);
  const coll = async (c) => { const d = await docs(); return Object.keys(d).filter(k=>k.startsWith(c+'/')).map(k=>Object.assign({_id:k.split('/')[1]}, d[k])); };
  const panel = () => page.textContent('#panel');
  const submit = async () => { await page.click('.modal button[type="submit"]'); await page.waitForTimeout(600); };
  // Menu
  await act('nav:overview'); await page.waitForTimeout(300);
  const navText = await page.textContent('#rail');
  ok(['Attendance','Duties','Leave','Performance'].every(x=>navText.includes(x)), 'Team menu has Attendance, Duties, Leave, Performance');
  ok((await panel()).includes('Team today'), 'dashboard shows "Team today"');
  // HR details
  // (The server function saveEmployeeProfile is stood in for here; its own
  // checks are in unit/staffdir.test.js.)
  await page.evaluate(() => {
    window.__fakeDocs['meta/departments'] = { list:[{id:'poultry-operations', name:'Poultry Operations', active:true}] }; window.__notifyDoc('meta/departments');
    window.__fnResults = Object.assign(window.__fnResults||{}, { saveEmployeeProfile: function(d){ window.__fakeDocs['staffProfiles/'+d.uid] = Object.assign({}, window.__fakeDocs['staffProfiles/'+d.uid]||{}, {department:'Poultry Operations', leaveDays:d.leaveDays}); window.__notifyCol('staffProfiles/'+d.uid); return {ok:true, changed:2}; } });
  });
  await page.waitForTimeout(150);
  await act('open-staff-hr:fh1'); await page.waitForTimeout(300);
  await page.selectOption('.modal [name="department"]', 'poultry-operations'); await page.fill('.modal [name="leaveDays"]', '18'); await submit();
  const hrArgs = await page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='saveEmployeeProfile').pop());
  ok(hrArgs && hrArgs.data.uid==='fh1' && hrArgs.data.department==='poultry-operations' && hrArgs.data.leaveDays===18, 'HR details sent to the server (department, 18 leave days)');
  ok((await coll('staffProfiles')).some(p=>p._id==='fh1' && p.department==='Poultry Operations' && p.leaveDays===18), 'HR details saved (department, 18 leave days)');
  // Attendance
  await act('nav:attendance'); await page.waitForTimeout(400);
  ok((await panel()).includes('Daily register') && (await panel()).includes('Kip'), 'attendance register lists the team');
  await act('att-mark:fh1:absent'); await page.waitForTimeout(400);
  const today = await page.evaluate(()=>{ const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); });
  ok((await coll('attendance')).some(a=>a._id===today+'_fh1' && a.status==='absent'), 'marked Kip absent today');
  await act('att-mark:fh1:present'); await page.waitForTimeout(400);
  ok((await coll('attendance')).some(a=>a._id===today+'_fh1' && a.status==='present'), 'changed to present');
  await page.screenshot({path:path.join(__dirname,'out')+'/attendance.png', fullPage:true});
  // Duties
  await act('open-add-duty'); await page.waitForTimeout(200);
  await page.fill('.modal [name="title"]', 'Clean and disinfect brooder'); await page.selectOption('.modal [name="assigneeUid"]', 'fh1'); await page.selectOption('.modal [name="priority"]','high'); await submit();
  const duty = (await coll('duties')).find(d=>d.title==='Clean and disinfect brooder');
  ok(duty && duty.assigneeUid==='fh1' && duty.status==='open' && duty.createdBy==='testadmin', 'duty assigned to Kip');
  // Leave recorded by manager + review
  await act('nav:leave'); await page.waitForTimeout(300);
  await act('open-leave-record'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="uid"]','sup1'); await page.fill('.modal [name="start"]','2026-12-14'); await page.fill('.modal [name="end"]','2026-12-19'); await submit();
  const sueLeave = (await coll('leaveRequests')).find(l=>l.uid==='sup1');
  ok(sueLeave && sueLeave.status==='approved' && sueLeave.days===6, 'leave recorded for Sue: 6 working days, approved');
  await act('open-leave-record'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="uid"]','sup1'); await page.fill('.modal [name="start"]','2026-12-18'); await page.fill('.modal [name="end"]','2026-12-20'); await submit();
  ok((await page.textContent('#toast-root')).includes('already leave'), 'overlapping leave refused');
  await act('close-modal');
  await act('open-add-review:fh1'); await page.waitForTimeout(200);
  await page.selectOption('.modal [name="rate_quality"]','4'); await page.selectOption('.modal [name="rate_animalCare"]','5'); await page.fill('.modal [name="strengths"]','Careful with chicks'); await page.check('.modal [name="shared"]'); await submit();
  ok((await coll('performanceReviews')).some(r=>r.uid==='fh1' && r.shared && r.ratings.quality===4), 'shared review saved for Kip');
  await page.evaluate(()=>{ window.__fakeDocs['performanceReviews/private1'] = {uid:'fh1', shared:false, period:'Q1', date:'2026-03-01', ratings:{quality:1}, reviewerUid:'testadmin', strengths:'PRIVATE NOTE'}; });
  const cloud = await page.evaluate(()=>{ const o={}; Object.keys(window.__fakeDocs).forEach(k=>{ if(/^(staffProfiles|attendance|leaveRequests|duties|performanceReviews)\//.test(k)) o[k]=window.__fakeDocs[k]; }); return o; });
  console.log(errors.length ? 'JS ERRORS (owner): '+errors.join(' | ') : 'no JS errors (owner)');
  // ---- Farmhand
  const fh = await boot(browser, 'fh1', cloud);
  const fp = fh.page, fdocs = () => fp.evaluate(() => window.__fakeDocs);
  const fsub = async () => { await fp.click('.modal button[type="submit"]'); await fp.waitForTimeout(600); };
  await fh.act('nav:overview'); await fp.waitForTimeout(300);
  ok((await fp.textContent('#panel')).includes('My day') && (await fp.textContent('#panel')).includes('Clean and disinfect brooder'), 'farmhand dashboard shows "My day" with the duty');
  const qs = await fp.evaluate(()=>window.__queries.filter(q=>/^(attendance|leaveRequests|duties|performanceReviews)$/.test(q.path)));
  ok(qs.length===4 && qs.every(q=>q.filters.some(f=>(f[0]==='uid'||f[0]==='assigneeUid') && f[2]==='fh1')), 'farmhand only asks for their own records');
  await fh.act('nav:duties'); await fp.waitForTimeout(300);
  const dId = Object.keys(await fdocs()).find(k=>k.startsWith('duties/')).split('/')[1];
  await fh.act('open-duty-done:'+dId); await fp.waitForTimeout(200); await fp.fill('.modal [name="doneNote"]','Done with Virkon'); await fsub();
  ok((await fdocs())['duties/'+dId].status==='done' && (await fdocs())['duties/'+dId].doneBy==='fh1', 'farmhand marks the duty done');
  await fh.act('nav:leave'); await fp.waitForTimeout(300);
  ok((await fp.textContent('#panel')).includes('18'), 'farmhand sees their own 18-day allowance');
  await fh.act('open-leave-request'); await fp.waitForTimeout(200);
  await fp.fill('.modal [name="start"]','2026-12-28'); await fp.fill('.modal [name="end"]','2026-12-31'); await fp.fill('.modal [name="reason"]','Family visit'); await fsub();
  const kl = Object.values(await fdocs()).find(x=>x && x.reason==='Family visit');
  ok(kl && kl.status==='pending' && kl.uid==='fh1' && kl.days===4, 'farmhand requests 4 days (pending)');
  await fh.act('nav:performance'); await fp.waitForTimeout(300);
  const perf = await fp.textContent('#panel');
  ok(perf.includes('Careful with chicks') && !perf.includes('PRIVATE NOTE'), 'farmhand sees the shared review, not the private one');
  await fp.screenshot({path:path.join(__dirname,'out')+'/farmhand-performance.png', fullPage:true});
  console.log(fh.errors.length ? 'JS ERRORS (farmhand): '+fh.errors.join(' | ') : 'no JS errors (farmhand)');
  await browser.close();
})();
