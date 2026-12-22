// Motion and visual effects: which effect runs on which date, that the
// birthday experience carries on across pages without restarting, that
// page animations run only when a different page is opened, that figures
// count up once and end on the real value, that everything can be turned
// off, and that reduced-motion devices get no movement.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
const OUT = path.join(__dirname, 'out', 'fx'); fs.mkdirSync(OUT, { recursive:true });

const PREFS = { visibility:'day', greeting:'celebrate', showPhoto:true, notifyCalendar:true };
// Nairobi is UTC+3 all year: 09:00 in Nairobi is 06:00Z.
const at = (iso, hhmm) => new Date(iso+'T'+(hhmm||'09:00')+':00+03:00');

async function boot(browser, o){
  o = o || {};
  const ctx = o.ctx || await browser.newContext({ viewport: o.viewport || {width:1366,height:900}, serviceWorkers:'block', timezoneId: o.tz || 'Africa/Nairobi',
    colorScheme: o.dark ? 'dark' : 'light', reducedMotion: o.reduce ? 'reduce' : 'no-preference' });
  const page = await ctx.newPage();
  await page.clock.install({ time: o.time });
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if(m.type()==='error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const celebrations = Object.assign({ todayBirthdays:[], teamBirthdays:[], me:{ md:null, prefs:PREFS } }, o.celeb || {});
  const pre = (o.pre||'')+'window.__fnResults = Object.assign(window.__fnResults||{}, { getTeamCelebrations: '+(o.celebError ? '{__error:{code:"not-found",message:"not found"}}' : JSON.stringify(celebrations))+', sendBirthdayWish:{ok:true}, setBirthdayPrefs:function(d){ return {prefs:d}; } });';
  const post = 'window.__fakeDocs["users/testadmin"] = Object.assign({}, window.__fakeDocs["users/testadmin"]||{}, {role:"administrator", name:"Enock"}); window.__fakeDocs["users/t_kip"] = {role:"employee", jobTitle:"farmhand", name:"Kip Test"}; var __f = window.__fakeDocs["farms/kenokip"]; __f.settings = __f.settings || {}; '+
    (o.calendar ? '__f.settings.calendar = '+JSON.stringify(o.calendar)+';' : '')+
    (o.events ? '__f.farmEvents = '+JSON.stringify(o.events)+';' : '')+
    (o.messages ? o.messages.map((m,i) => 'window.__fakeDocs["messages/w'+i+'"] = '+JSON.stringify(m)+';').join('') : '');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? pre+seed+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1500);
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const text = sel => page.$eval(sel, e => e.textContent.replace(/\s+/g,' ').trim()).catch(() => '');
  const has = sel => page.$(sel).then(Boolean);
  await act('sector-all'); await act('nav:overview'); await page.waitForTimeout(300);
  return { ctx, page, errors, act, text, has };
}
const ME = (md, extra) => ({ me:{ md, prefs:Object.assign({}, PREFS, extra||{}) } });
const PERSON = (uid, name, dept) => ({ uid, name, department:dept||'', photoURL:null });

(async () => {
  const browser = await chromium.launch();
  let b;
  const fx = () => b.page.evaluate(() => Object.assign({ html: document.documentElement.dataset.fx, deco: document.documentElement.dataset.fxDeco, canvas: !!document.getElementById('fx-canvas') }, window.KFFx.state()));

  // 1. Effect by date.
  const DATES = [['2026-12-22','christmas','christmas'],['2026-12-31','newyear','newyear'],['2026-06-01','national','national'],['2026-04-06','easter','easter'],
    ['2026-04-20','rain',''],['2026-02-10','dry',''],['2026-07-20','cool','']];
  for(const [d, mode, deco] of DATES){
    b = await boot(browser, { time: at(d) });
    const s = await fx();
    ok(s.html === mode && s.mode === mode && s.running && s.particles > 0, '1. '+d+': "'+mode+'" effect runs ('+s.mode+', '+s.particles+' particles)');
    if(deco) ok(s.deco === deco && await b.has('#fx-top .fx-garland, #fx-top .fx-bunting'), '1. '+d+': '+deco+' decorations hang across the header');
    ok(!b.errors.length, '1. '+d+': no errors '+b.errors.join(' | '));
    if(d === '2026-12-22') ok(await b.has('#fx-top .fx-bulb'), '1. Christmas: twinkling lights on the garland');
    if(d === '2026-06-01') ok(/Madaraka/.test(await b.text('#fx-ribbon')), '1. Madaraka Day: a national-day banner on the page');
    if(d === '2026-12-31') ok(/New Year/i.test(await b.text('#fx-ribbon')), '1. 31 December: a New Year banner');
    await b.ctx.close();
  }

  // 2. Birthday: one experience that carries on across every page.
  b = await boot(browser, { time: at('2026-06-15'), celeb: Object.assign(ME('06-15'), { todayBirthdays:[PERSON('testadmin','Enock','Administration')] }) });
  await b.page.waitForTimeout(600); await b.act('bday-close'); await b.page.waitForTimeout(300);
  let s = await fx();
  ok(s.mode === 'birthday' && s.running, '2. birthday: confetti, balloons and sparkles run');
  ok(/Happy Birthday, Enock!/.test(await b.text('#fx-ribbon')), '2. the birthday banner greets the person by name');
  await b.page.evaluate(() => { window.__fxCanvas = document.getElementById('fx-canvas'); window.__fxRibbon = document.querySelector('#fx-ribbon .fx-rb'); });
  for(const sec of ['finance','flock','team','reports','overview']){
    await b.act('nav:'+sec); await b.page.waitForTimeout(250);
    const same = await b.page.evaluate(() => ({ canvas: document.getElementById('fx-canvas') === window.__fxCanvas, ribbon: document.querySelector('#fx-ribbon .fx-rb') === window.__fxRibbon, mode: window.KFFx.state().mode }));
    ok(same.canvas && same.ribbon && same.mode === 'birthday', '2. on "'+sec+'": the same effects and banner carry on (not restarted)');
  }
  ok(await b.page.evaluate(() => getComputedStyle(document.querySelector('.rail-avatar'), '::after').content !== 'none'), '2. a party hat sits on the profile picture');
  await b.act('bday-replay'); await b.page.waitForTimeout(400);
  ok(await b.has('#bday-overlay'), '2. Replay plays the celebration again');
  await b.act('bday-close'); await b.page.waitForTimeout(300);
  ok(!b.errors.length, '2. no errors '+b.errors.join(' | '));
  await b.ctx.close();

  // 3. Page animations only when a different page opens; never on background re-draws.
  b = await boot(browser, { time: at('2026-02-10') });
  await b.act('nav:finance'); await b.page.waitForTimeout(60);
  ok(await b.has('#panel.pg-enter') && await b.has('#topbar.pg-enter'), '3. opening a page plays the page entrance');
  await b.page.waitForTimeout(1300);
  ok(!(await b.has('#panel.pg-enter')), '3. the entrance class clears afterwards');
  await b.page.evaluate(() => document.querySelector('[data-action="fx-toggle"]') && 0);
  await b.page.evaluate(() => { const e = new Event('resize'); window.dispatchEvent(e); });
  await b.act('nav:finance'); await b.page.waitForTimeout(60);
  ok(!(await b.has('#panel.pg-enter')), '3. re-drawing the same page does not animate again');
  await b.ctx.close();

  // 4. Figures count up once, and end exactly on the real value.
  b = await boot(browser, { time: at('2026-02-10') });
  await b.act('nav:eggs'); await b.page.waitForTimeout(80);
  const mid = await b.page.$$eval('.stats-hero .stat-value, .stats-hero .kpi-value', els => els.map(e => e.textContent));
  await b.page.waitForTimeout(1200);
  const end = await b.page.$$eval('.stats-hero .stat-value, .stats-hero .kpi-value', els => els.map(e => e.textContent));
  await b.act('nav:overview'); await b.page.waitForTimeout(200); await b.act('nav:eggs'); await b.page.waitForTimeout(80);
  const again = await b.page.$$eval('.stats-hero .stat-value, .stats-hero .kpi-value', els => els.map(e => e.textContent));
  // The real values: render the same page with page animations off.
  await b.page.evaluate(() => { localStorage.setItem('kf-motion', JSON.stringify({ pages:false })); });
  await b.act('nav:overview'); await b.act('nav:eggs'); await b.page.waitForTimeout(80);
  const real = await b.page.$$eval('.stats-hero .stat-value, .stats-hero .kpi-value', els => els.map(e => e.textContent));
  ok(end.length > 0 && JSON.stringify(mid) !== JSON.stringify(end), '4. headline figures count up the first time ('+mid[0]+' → '+end[0]+')');
  ok(JSON.stringify(end) === JSON.stringify(real), '4. they end exactly on the real figures');
  ok(JSON.stringify(again) === JSON.stringify(real), '4. opening the page again shows the figures straight away (no second count)');
  await b.ctx.close();

  // 5. Turning effects off: the ✨ button, personal settings, the farm switch.
  b = await boot(browser, { time: at('2026-12-22') });
  await b.act('fx-toggle'); await b.page.waitForTimeout(200);
  s = await fx();
  ok(!s.running && !s.canvas && s.html === 'off', '5. the ✨ button stops all moving effects (canvas removed)');
  ok(await b.has('#fx-top .fx-garland'), '5. decorations stay (they do not move the page)');
  await b.act('nav:finance'); await b.page.waitForTimeout(200);
  ok(!(await fx()).running, '5. the choice holds on other pages');
  await b.act('fx-toggle'); await b.page.waitForTimeout(200);
  ok((await fx()).running, '5. pressing it again turns them back on');
  await b.act('nav:settings'); await b.page.waitForTimeout(300);
  ok(await b.has('form[data-form="motion-settings"]'), '5. Settings has a "Motion & effects" card');
  await b.page.evaluate(() => { const f = document.querySelector('form[data-form="motion-settings"]'); f.querySelector('[name="celebrations"]').checked = false; f.querySelector('[value="subtle"]').checked = true; f.requestSubmit(); });
  await b.page.waitForTimeout(300);
  s = await fx();
  ok(['rain','dry','cool'].indexOf(s.mode) !== -1 && s.intensity === 'subtle', '5. with celebrations off, only the season effect runs, at the chosen strength ('+s.mode+', '+s.intensity+')');
  await b.ctx.close();
  b = await boot(browser, { time: at('2026-12-22'), calendar: { animations:false } });
  s = await fx();
  ok(!s.running && !(await b.has('.fx-toggle')), '5. the owner\'s farm-wide switch turns moving effects off for everyone');
  await b.ctx.close();

  // 6. Devices that ask for reduced motion: no movement at all.
  b = await boot(browser, { time: at('2026-12-22'), reduce: true });
  s = await fx();
  ok(!s.canvas && !s.running, '6. reduced motion: no particle canvas');
  await b.act('nav:finance'); await b.page.waitForTimeout(60);
  ok(await b.page.evaluate(() => getComputedStyle(document.querySelector('#panel > *')).animationName === 'none'), '6. reduced motion: no page entrance');
  ok(await b.page.evaluate(() => getComputedStyle(document.querySelector('.fx-bulb')).animationName === 'none'), '6. reduced motion: lights stay still');
  await b.ctx.close();

  // 7. Effects never get in the way: click-through, under dialogs, pause in the background, no overflow on phones.
  b = await boot(browser, { time: at('2026-12-22'), viewport: {width:390, height:844} });
  const cv = await b.page.evaluate(() => { const c = getComputedStyle(document.getElementById('fx-canvas')); return { pe: c.pointerEvents, z: +c.zIndex }; });
  ok(cv.pe === 'none' && cv.z < 65, '7. the effects layer lets every tap through and sits under dialogs');
  ok(await b.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), '7. phone: no sideways scrolling');
  await b.page.evaluate(() => { Object.defineProperty(document, 'hidden', { value:true, configurable:true }); document.dispatchEvent(new Event('visibilitychange')); });
  await b.page.waitForTimeout(150);
  ok(!(await fx()).animating, '7. effects pause when the app is in the background');
  await b.page.evaluate(() => { Object.defineProperty(document, 'hidden', { value:false, configurable:true }); document.dispatchEvent(new Event('visibilitychange')); });
  await b.page.waitForTimeout(150);
  ok((await fx()).animating, '7. and resume when it comes back');
  await b.page.screenshot({ path: path.join(OUT, 'phone-christmas.png') });
  ok(!b.errors.length, '7. no errors '+b.errors.join(' | '));
  await b.ctx.close();

  // 8. Sign-in screen.
  const ctx = await browser.newContext({ viewport:{width:1366,height:900}, serviceWorkers:'block', timezoneId:'Africa/Nairobi' });
  const page = await ctx.newPage(); await page.clock.install({ time: at('2026-12-22') });
  const fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? 'window.__SIGNED_OUT=true;'+fake : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1500);
  ok(await page.$('.auth-fx i').then(Boolean), '8. sign-in: rising golden sparkles on the brand panel');
  await ctx.close();

  await browser.close();
})();
