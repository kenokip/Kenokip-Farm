// Working hours, shifts and check-out: a farmhand picks a shift and checks
// in, checks out early (with a confirmation), is warned outside farm hours,
// and the owner sees In / Out / Hours and edits the working hours.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
const USERS = { 'users/testadmin':{role:'administrator', name:'Enock', email:'admin@test.local'}, 'users/fh1':{role:'employee', jobTitle:'farmhand', name:'Kip', email:'kip@test.local'}, 'users/sup1':{role:'employee', jobTitle:'supervisor', name:'Sue', email:'sue@test.local'} };
async function boot(browser, who, when, cloud){
  const ctx = await browser.newContext({ viewport: who==='fh1'?{width:390,height:844}:{width:1366,height:900}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  await page.clock.setFixedTime(new Date(when));
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const pre = who==='fh1' ? 'window.__CLAIMS={role:"employee",jobTitle:"farmhand",name:"Kip"}; window.__UID="fh1";' : '';
  const post = 'var __extra = '+JSON.stringify(Object.assign({}, USERS, cloud||{}))+'; Object.keys(__extra).forEach(function(k){ if(k!=="farms/kenokip") window.__fakeDocs[k]=__extra[k]; });';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? pre+seed+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  return {page, errors, act, ctx};
}
(async () => {
  try{ fs.mkdirSync(path.join(__dirname,'out'), {recursive:true}); }catch(e){}
  const browser = await chromium.launch();
  // Sunday 6 Dec 2026, 05:04 — farm opens 05:00
  const fh = await boot(browser, 'fh1', '2026-12-06T05:04:00');
  const p = fh.page, docs = () => p.evaluate(() => window.__fakeDocs), att = async () => (await docs())['attendance/2026-12-06_fh1'];
  await fh.act('nav:attendance'); await p.waitForTimeout(400);
  const txt = await p.textContent('#panel');
  ok(/Morning shift 5:00 am–1:30 pm/.test(txt) && /Evening shift 1:00 pm–9:00 pm/.test(txt), 'farmhand sees today\'s shifts (morning / evening)');
  ok(txt.includes('Farm hours') && txt.includes('Saturday') && txt.includes('6:01 pm – 10:00 pm'), 'farm hours card lists Saturday evening opening');
  await fh.act('att-checkin'); await p.waitForTimeout(300);
  ok(await p.$('.shift-opt'), 'checking in asks which shift');
  await fh.act('att-checkin-shift:morning'); await p.waitForTimeout(500);
  let a = await att();
  ok(a && a.status==='present' && a.checkIn==='05:04' && a.shift==='Morning shift' && a.shiftEnd==='13:30', 'checked in on time to the morning shift');
  ok((await p.textContent('#panel')).includes('Check out — done for today'), 'check-out button shows once on duty');
  // 11:00 — before the shift ends: asks first
  await p.clock.setFixedTime(new Date('2026-12-06T11:00:00'));
  await fh.act('att-checkout'); await p.waitForTimeout(300);
  ok((await p.textContent('.modal')).includes('ends at 1:30 pm'), 'early check-out asks for confirmation');
  await p.click('#confirm-yes-btn'); await p.waitForTimeout(500);
  a = await att();
  ok(a.checkOut==='11:00' && a.workedMins===356 && /early|before the end/i.test(a.checkOutNote||''), 'checked out at 11:00 — 5h 56m, noted as early');
  ok((await p.textContent('#panel')).includes('Done for today'), 'shows "Done for today"');
  await p.screenshot({path:path.join(__dirname,'out')+'/shift-done.png', fullPage:true});
  // Late check-in on Monday 05:40 (10-minute grace)
  await p.clock.setFixedTime(new Date('2026-12-07T05:40:00')); await fh.act('nav:overview'); await fh.act('nav:attendance'); await p.waitForTimeout(300);
  await fh.act('att-checkin'); await p.waitForTimeout(200); await fh.act('att-checkin-shift:morning'); await p.waitForTimeout(500);
  ok(((await docs())['attendance/2026-12-07_fh1']||{}).status==='late', 'checking in 40 minutes after the shift start is "late"');
  // Saturday 10:00 — farm closed until 18:01
  await p.clock.setFixedTime(new Date('2026-12-12T10:00:00')); await fh.act('nav:overview'); await fh.act('nav:attendance'); await p.waitForTimeout(300);
  await fh.act('att-checkin'); await p.waitForTimeout(300);
  ok((await p.textContent('.modal')).includes('The farm is closed right now'), 'Saturday morning: warned the farm is closed');
  await fh.act('close-modal');
  console.log(fh.errors.length ? 'JS ERRORS (farmhand): '+fh.errors.join(' | ') : 'no JS errors (farmhand)');
  const cloud = await p.evaluate(()=>{ const o={}; Object.keys(window.__fakeDocs).forEach(k=>{ if(/^attendance\//.test(k)) o[k]=window.__fakeDocs[k]; }); return o; });
  await fh.ctx.close();
  // Owner, Monday 07:00
  const ow = await boot(browser, 'owner', '2026-12-07T07:00:00', cloud);
  const q = ow.page, odocs = () => q.evaluate(() => window.__fakeDocs);
  const pick = await q.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await q.waitForTimeout(400); }
  await ow.act('nav:attendance'); await q.waitForTimeout(400);
  const head = await q.textContent('#panel table thead');
  ok(['Shift','In','Out','Hours'].every(h=>head.includes(h)), 'register shows Shift / In / Out / Hours');
  ok(await q.$('[data-action="att-out-for:fh1"]'), 'team lead can check Kip out');
  await ow.act('att-out-for:fh1'); await q.waitForTimeout(200);
  await q.fill('.modal [name="time"]', '13:35'); await q.click('.modal button[type="submit"]'); await q.waitForTimeout(500);
  const k = (await odocs())['attendance/2026-12-07_fh1'];
  ok(k && k.checkOut==='13:35' && k.workedMins===475, 'owner records Kip\'s check-out (7h 55m)');
  await ow.act('nav:settings'); await q.waitForTimeout(400);
  ok(await q.$('form[data-form="work-hours"]'), 'Settings has a Working hours card');
  await q.evaluate(()=>{ const f=document.querySelector('form[data-form="work-hours"]'); f.querySelector('[name="f_fri_c"]').value='16:30'; f.requestSubmit(); });
  await q.waitForTimeout(600);
  const wh = (await odocs())['farms/kenokip'].settings.workHours;
  ok(wh && wh.farm.fri[1]==='16:30' && wh.farm.sat[0]==='18:01' && wh.roles.farmhand[0].wk[0]==='05:00', 'working hours saved (Friday closes 16:30, others kept)');
  await q.screenshot({path:path.join(__dirname,'out')+'/working-hours.png', fullPage:true});
  console.log(ow.errors.length ? 'JS ERRORS (owner): '+ow.errors.join(' | ') : 'no JS errors (owner)');
  await browser.close();
})();
