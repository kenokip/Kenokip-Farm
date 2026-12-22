// Farm calendar, occasions and birthdays: the 14 scenarios from the
// request, run against the real app with made-up test people and fixed
// dates (no real employee's birthday is used or changed). The server
// functions are stood in for here; their own checks are in
// rules/birthdays.test.mjs and the date engine's in unit/calendar.test.js.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
const OUT = path.join(__dirname, 'out', 'calendar'); fs.mkdirSync(OUT, { recursive:true });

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

  // 1. Signing in on your birthday: the celebration plays, the dashboard greets you.
  b = await boot(browser, { time: at('2026-06-15'), celeb: Object.assign(ME('06-15'), { todayBirthdays:[PERSON('testadmin','Enock','Administration')] }) });
  await b.page.waitForTimeout(900);
  ok(await b.has('#bday-overlay'), '1. birthday sign-in: the celebration opens by itself');
  ok(/BIRTHDAY/i.test(await b.text('#bb-title')) && /Enock/.test(await b.text('#bb-title')), '1. the celebration names the person ("Happy Birthday, Enock!")');
  ok(/Today we celebrate you/.test(await b.text('.bb-msg')), '1. it carries the birthday message');
  ok(await b.has('.confetti-canvas'), '1. confetti runs (motion allowed)');
  await b.page.screenshot({ path: path.join(OUT, '01-birthday-celebration.png') });
  await b.act('bday-close'); await b.page.waitForTimeout(400);
  ok(!(await b.has('#bday-overlay')), '1. "Thank you!" closes it');
  ok(/^Happy Birthday, Enock!/.test(await b.text('#overview-greeting h2')), '1. dashboard greeting: "Happy Birthday, Enock! 🎉"');
  ok(await b.has('.topbar-actions .bday-chip'), '1. a birthday chip with Replay sits in the page header');
  ok(await b.has('.rail-bday'), '1. the sidebar profile shows the birthday ribbon');
  ok(/Happy birthday, Enock/.test(await b.text('.dash-celebrations .cel-today.mine')), '1. the Celebrations card shows your own birthday');
  await b.page.screenshot({ path: path.join(OUT, '02-birthday-dashboard.png') });

  // 9. Moving between pages does not restart it, and the chip stays.
  await b.act('nav:calendar'); await b.page.waitForTimeout(400);
  await b.act('nav:overview'); await b.page.waitForTimeout(400);
  ok(!(await b.has('#bday-overlay')), '9. changing pages does not replay the celebration');
  await b.act('nav:inventory'); await b.page.waitForTimeout(300);
  ok(await b.has('.topbar-actions .bday-chip'), '9. the birthday chip is on other pages too');
  await b.act('bday-replay'); await b.page.waitForTimeout(400);
  ok(await b.has('#bday-overlay'), '9. Replay opens the celebration again');
  await b.act('bday-close'); await b.page.waitForTimeout(300);

  // 8. A second sign-in on the same day in the same session: no automatic replay.
  await b.page.reload(); await b.page.waitForTimeout(1600);
  ok(!(await b.has('#bday-overlay')), '8. reopening in the same session does not play it again');
  ok(await b.has('.topbar-actions .bday-chip'), '8. ...but the chip and Replay are still there');
  ok(b.errors.length===0, '1/8/9. no errors ('+b.errors.join(' | ')+')');
  //    A new session (new tab/window) celebrates again.
  await b.ctx.close();
  const p2 = await boot(browser, { time: at('2026-06-15', '11:00'), celeb: Object.assign(ME('06-15'), { todayBirthdays:[PERSON('testadmin','Enock')] }) });
  await p2.page.waitForTimeout(900);
  ok(await p2.has('#bday-overlay'), '8. a new session on the birthday celebrates again');
  await p2.ctx.close();

  // 2. A normal day: time-of-day greeting, no celebration.
  b = await boot(browser, { time: at('2026-07-08', '08:10'), celeb: ME('03-02') });
  ok(/^Good morning, Enock!/.test(await b.text('#overview-greeting h2')), '2. normal day: "Good morning, Enock!"');
  ok(!(await b.has('#bday-overlay')) && !(await b.has('.bday-chip')), '2. normal day: no birthday celebration or chip');
  ok(await b.has('.dash-season'), '2. the season card is on the dashboard');
  ok(/Cool, dry season/.test(await b.text('.dash-season .season-name')), '2. 8 July is in the cool, dry season');
  ok(/not a forecast/.test(await b.text('.dash-season')), '2. the season card says it is a broad pattern, not a forecast');
  ok(b.errors.length===0, '2. no errors ('+b.errors.join(' | ')+')');
  await b.ctx.close();

  // 3. Two birthdays on the same date, and sending a wish.
  b = await boot(browser, { time: at('2026-09-03'), celeb: Object.assign(ME(null), { todayBirthdays:[PERSON('t_ann','Ann Test','Dairy'), PERSON('t_ben','Ben Test','Poultry')] }) });
  const todays = await b.page.$$eval('.dash-celebrations .cel-today-name', els => els.map(e => e.textContent));
  ok(todays.length===2 && /Ann/.test(todays[0]) && /Ben/.test(todays[1]), '3. two birthdays today: both are celebrated ('+todays.join(' / ')+')');
  const chips = await b.text('#overview-greeting .occ-chips');
  ok(/Today we celebrate Ann/.test(chips) && /Today we celebrate Ben/.test(chips), '3. both appear in the greeting\'s secondary row');
  ok(!(await b.has('#bday-overlay')), '3. a colleague\'s birthday does not open your own celebration');
  await b.page.screenshot({ path: path.join(OUT, '03-two-birthdays.png') });
  await b.act('bday-wish:t_ann'); await b.page.waitForTimeout(300);
  ok(/Wish Ann a happy birthday/.test(await b.text('.modal-head h3')), '3. "Send wishes" opens the wish form for Ann');
  await b.page.fill('form[data-form="birthday-wish"] textarea[name="message"]', 'Happy birthday Ann!');
  await b.page.click('form[data-form="birthday-wish"] button[type="submit"]'); await b.page.waitForTimeout(400);
  const wish = await b.page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='sendBirthdayWish').pop());
  ok(wish && wish.data.to==='t_ann' && wish.data.message==='Happy birthday Ann!', '3. the wish goes to Ann with the personal text');
  await b.act('open-notices'); await b.page.waitForTimeout(300);
  ok(/Today is Ann Test's birthday/.test(await b.text('.notice-cal')), '3. notifications list today\'s birthdays');
  ok(b.errors.length===0, '3. no errors ('+b.errors.join(' | ')+')');
  await b.ctx.close();

  // 4. A birthday on a public holiday: the birthday leads, the holiday is secondary.
  b = await boot(browser, { time: at('2026-06-01'), celeb: ME('06-01', { greeting:'quiet' }) });
  ok(/^Happy Birthday, Enock!/.test(await b.text('#overview-greeting h2')), '4. birthday on Madaraka Day: the birthday is the headline');
  ok(/Madaraka Day today/.test(await b.text('#overview-greeting .occ-chips')), '4. ...and Madaraka Day is in the secondary row');
  // 7. Greeting preference "quiet": banner and chip, no automatic animation.
  ok(!(await b.has('#bday-overlay')) && !(await b.has('.confetti-canvas')), '7. greeting "quiet": no automatic celebration or confetti');
  ok(await b.has('.bday-chip'), '7. greeting "quiet": the birthday chip still shows');
  await b.ctx.close();
  b = await boot(browser, { time: at('2026-06-01'), celeb: ME('06-01', { greeting:'off' }) });
  ok(/^Happy Madaraka Day!/.test(await b.text('#overview-greeting h2')), '7. greeting "off": no birthday greeting; the holiday greeting leads');
  ok(!(await b.has('.bday-chip')) && !(await b.has('#bday-overlay')), '7. greeting "off": no chip, no celebration');
  ok(await b.has('#overview-greeting.occ-national') && await b.has('.occ-flagband'), '4. Madaraka Day uses the national-colours band');
  // Preferences form sends the choices.
  await b.act('nav:settings'); await b.page.waitForTimeout(400);
  await b.page.evaluate(() => { const f = document.querySelector('form[data-form="birthday-prefs"]'); f.querySelector('input[name="visibility"][value="private"]').checked = true; f.requestSubmit(); });
  await b.page.waitForTimeout(400);
  const pref = await b.page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='setBirthdayPrefs').pop());
  ok(pref && pref.data.visibility==='private' && pref.data.greeting==='off', '7. the preferences form saves visibility and greeting');
  ok(b.errors.length===0, '4/7. no errors ('+b.errors.join(' | ')+')');
  await b.ctx.close();

  // 5. Near midnight in the farm's time zone.
  b = await boot(browser, { time: at('2026-06-14', '23:58'), celeb: ME('06-15') });
  ok(!(await b.has('.bday-chip')), '5. 23:58 on the 14th (Nairobi): not yet the birthday');
  await b.page.evaluate(() => { window.__fnResults.getTeamCelebrations = { todayBirthdays:[{uid:'testadmin', name:'Enock'}], teamBirthdays:[], me:{ md:'06-15', prefs:{visibility:'day', greeting:'celebrate', showPhoto:true, notifyCalendar:true} } }; });
  await b.page.clock.fastForward('03:00'); await b.page.waitForTimeout(1200);
  ok(await b.has('.bday-chip'), '5. after midnight the app notices the new day by itself and the birthday begins');
  ok(await b.has('#bday-overlay'), '5. ...and the celebration plays');
  await b.ctx.close();
  //    The farm's time zone wins over the phone's.
  b = await boot(browser, { tz:'America/New_York', time: new Date('2026-06-14T21:30:00Z'), celeb: ME('06-15', { greeting:'quiet' }) });
  ok(await b.has('.bday-chip'), '5. a phone set to New York (still the 14th there) follows farm time: it is already the 15th');
  await b.ctx.close();

  // 6. Visibility: someone who keeps theirs private is not in the lists the
  //    server sends, so the app shows nobody; a shared one shows in upcoming.
  b = await boot(browser, { time: at('2026-09-03'), celeb: Object.assign(ME(null), { teamBirthdays:[{ uid:'t_cy', name:'Cy Test', md:'09-10', department:'Crops' }] }) });
  const up = await b.text('.dash-celebrations');
  ok(/Cy Test/.test(up) && /10 September/.test(up), '6. a shared birthday shows as upcoming with day and month');
  ok(!/\b(19|20)\d\d\b/.test(await b.page.$eval('.dash-celebrations .cel-list', e => e.textContent).catch(() => '')), '6. no birth year appears');
  ok(!/Dee/.test(up), '6. people who keep theirs private are not listed');
  await b.ctx.close();

  // 10. Phone width. 11. Dark mode.
  b = await boot(browser, { viewport:{width:390,height:844}, dark:true, time: at('2026-06-15'), celeb: Object.assign(ME('06-15'), { todayBirthdays:[PERSON('testadmin','Enock')] }) });
  await b.page.waitForTimeout(900);
  const over = await b.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(over<=1, '10. phone: the celebration fits the screen ('+over+'px overflow)');
  await b.page.screenshot({ path: path.join(OUT, '04-phone-dark-celebration.png') });
  await b.act('bday-close'); await b.page.waitForTimeout(300);
  await b.page.screenshot({ path: path.join(OUT, '05-phone-dark-dashboard.png'), fullPage:false });
  await b.act('nav:calendar'); await b.page.waitForTimeout(400);
  const over2 = await b.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(over2<=1, '10. phone: the calendar fits without sideways scrolling ('+over2+'px)');
  ok(await b.page.$$eval('.cal-cell', els => els.length)>=35, '10. phone: the month grid is shown');
  await b.page.screenshot({ path: path.join(OUT, '06-phone-dark-calendar.png') });
  const darkBg = await b.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  ok(/rgb\((\d{1,2}), (\d{1,2}), (\d{1,2})\)/.test(darkBg), '11. dark mode stays dark on the calendar ('+darkBg+')');
  ok(b.errors.length===0, '10/11. no errors ('+b.errors.join(' | ')+')');
  await b.ctx.close();

  // 12. Reduced motion: the celebration shows, without confetti or floating.
  b = await boot(browser, { reduce:true, time: at('2026-06-15'), celeb: ME('06-15') });
  await b.page.waitForTimeout(900);
  ok(await b.has('#bday-overlay'), '12. reduced motion: the celebration card still shows');
  ok(!(await b.has('.confetti-canvas')), '12. reduced motion: no confetti');
  ok(!(await b.has('.bb-replay')), '12. reduced motion: no "More confetti" button');
  const anim = await b.page.$eval('.bb-balloon', e => getComputedStyle(e).animationName);
  ok(anim==='none', '12. reduced motion: the balloons stay still');
  await b.ctx.close();

  // 13. Moving religious holidays on the Calendar page.
  b = await boot(browser, { time: at('2026-03-02') });
  await b.act('nav:calendar'); await b.page.waitForTimeout(400);
  ok(/March 2026/.test(await b.text('.cal-head')), '13. the calendar opens on this month');
  const mar20 = await b.page.$eval('[data-action="cal-day:2026-03-20"]', e => e.textContent);
  ok(/Eid al-Fitr/.test(mar20), '13. Eid al-Fitr 2026 shows on its expected date (20 March)');
  await b.act('cal-day:2026-03-20'); await b.page.waitForTimeout(300);
  ok(/expected date/.test(await b.text('.modal')), '13. ...marked as an expected date');
  await b.act('close-modal');
  await b.act('cal-move:1'); await b.page.waitForTimeout(300);
  const apr = await b.page.$eval('[data-action="cal-day:2026-04-03"]', e => e.textContent);
  ok(/Good Friday/.test(apr), '13. Good Friday 2026 is 3 April');
  ok(/Easter Monday/.test(await b.page.$eval('[data-action="cal-day:2026-04-06"]', e => e.textContent)), '13. Easter Monday 2026 is 6 April');
  await b.page.screenshot({ path: path.join(OUT, '07-calendar-april.png') });
  await b.act('cal-view:list'); await b.page.waitForTimeout(300);
  ok(/Next 90 days/.test(await b.text('.cal-head')) && /Good Friday/.test(await b.text('.cal-list')), '13. the Upcoming list includes Good Friday');
  await b.act('cal-view:week'); await b.page.waitForTimeout(300);
  ok(await b.page.$$eval('.cal-wday', e => e.length)===7, '13. the week view shows 7 days');
  ok(b.errors.length===0, '13. no errors ('+b.errors.join(' | ')+')');
  await b.ctx.close();
  //    An administrator's confirmed date replaces the estimate.
  b = await boot(browser, { time: at('2026-03-02'), calendar:{ eidDates:{ '2026':{ eidfitr:'2026-03-21' } } } });
  await b.act('nav:calendar'); await b.page.waitForTimeout(400);
  const c20 = await b.page.$eval('[data-action="cal-day:2026-03-20"]', e => e.textContent), c21 = await b.page.$eval('[data-action="cal-day:2026-03-21"]', e => e.textContent);
  ok(!/Eid/.test(c20) && /Eid al-Fitr/.test(c21), '13. a confirmed Eid date (21 March) replaces the estimate');
  await b.ctx.close();

  // 14. Year end, New Year and leap years.
  b = await boot(browser, { time: at('2026-12-22') });
  ok(/^Season's greetings, Enock!/.test(await b.text('#overview-greeting h2')) && await b.has('#overview-greeting.occ-christmas'), '14. 22 December: the Christmas season look and greeting');
  ok(await b.has('.occ-lights'), '14. ...with the string of lights');
  await b.page.screenshot({ path: path.join(OUT, '08-christmas-season.png') });
  await b.ctx.close();
  b = await boot(browser, { time: at('2026-12-25') });
  ok(/^Merry Christmas!/.test(await b.text('#overview-greeting h2')), '14. 25 December: "Merry Christmas!"');
  ok(/Boxing Day tomorrow/.test(await b.text('#overview-greeting .occ-chips')), '14. Boxing Day is flagged as tomorrow');
  await b.ctx.close();
  b = await boot(browser, { time: at('2026-12-31', '18:00') });
  const eve = await b.text('#overview-greeting h2');
  ok(/^Happy New Year's Eve, Enock!/.test(eve) && await b.has('#overview-greeting.occ-newyear') && !(await b.has('#overview-greeting.occ-christmas')), '14. 31 December: New Year only, Christmas dropped ("'+eve+'")');
  ok(/6 hours to go/.test(await b.text('#overview-greeting p')), '14. New Year\'s Eve shows the countdown');
  ok(/New Year's Day tomorrow/.test(await b.text('#overview-greeting .occ-chips')), '14. New Year\'s Day is flagged across the year end');
  await b.page.screenshot({ path: path.join(OUT, '09-new-years-eve.png') });
  await b.ctx.close();
  b = await boot(browser, { time: at('2027-01-01') });
  ok(/^Happy New Year!/.test(await b.text('#overview-greeting h2')), '14. 1 January 2027: "Happy New Year!"');
  await b.ctx.close();
  b = await boot(browser, { time: at('2027-01-03') });
  ok(/^Happy New Year, Enock!/.test(await b.text('#overview-greeting h2')) && await b.has('#overview-greeting.occ-newyear'), '14. 3 January: still the New Year look');
  await b.ctx.close();
  b = await boot(browser, { time: at('2027-01-04') });
  ok(!(await b.has('#overview-greeting.occ-newyear')) && !(await b.has('#overview-greeting.occ-christmas')), '14. 4 January: the festive look is gone');
  await b.ctx.close();
  b = await boot(browser, { time: at('2027-02-28'), celeb: ME('02-29', { greeting:'quiet' }) });
  ok(await b.has('.bday-chip'), '14. a 29 February birthday is celebrated on 28 February in 2027');
  await b.ctx.close();
  b = await boot(browser, { time: at('2028-02-28'), celeb: ME('02-29', { greeting:'quiet' }) });
  ok(!(await b.has('.bday-chip')), '14. ...but in leap year 2028 it waits for the 29th');
  await b.ctx.close();

  // Farm events: the owner adds one; an employee sees it but cannot edit.
  b = await boot(browser, { time: at('2026-08-03') });
  await b.act('nav:calendar'); await b.page.waitForTimeout(400);
  ok(await b.has('.topbar-actions [data-action="farm-event-new"]'), 'events: the owner has "Add event"');
  await b.act('farm-event-new'); await b.page.waitForTimeout(300);
  await b.page.fill('form[data-form="farm-event"] input[name="title"]', 'Vaccination day (test)');
  await b.page.fill('form[data-form="farm-event"] input[name="date"]', '2026-08-04');
  await b.page.selectOption('form[data-form="farm-event"] select[name="remindDays"]', '1');
  await b.page.click('form[data-form="farm-event"] button[type="submit"]'); await b.page.waitForTimeout(500);
  ok(/Vaccination day/.test(await b.page.$eval('[data-action="cal-day:2026-08-04"]', e => e.textContent)), 'events: the new event is on 4 August');
  const saved = await b.page.evaluate(() => (window.__fakeDocs['farms/kenokip'].farmEvents||[]).map(e => e.title+'@'+e.date));
  ok(saved.join()==='Vaccination day (test)@2026-08-04', 'events: saved on the farm record');
  await b.act('open-notices'); await b.page.waitForTimeout(300);
  ok(/Vaccination day \(test\) tomorrow/.test(await b.text('.notice-cal')), 'events: the reminder shows in notifications the day before');
  await b.act('close-modal');
  await b.page.screenshot({ path: path.join(OUT, '10-calendar-owner.png') });
  // Settings card
  await b.act('nav:settings'); await b.page.waitForTimeout(400);
  ok(await b.has('#calendar-settings'), 'settings: the owner sees Calendar & celebrations');
  await b.page.evaluate(() => { const f = document.querySelector('#calendar-settings form');
    f.querySelector('[name="obs_valentines"]').checked = false; f.querySelector('[name="new_name"]').value = 'Farm anniversary (test)';
    f.querySelector('[name="new_date"]').value = '2019-08-20'; f.requestSubmit(); });
  await b.page.waitForTimeout(500);
  const cal = await b.page.evaluate(() => window.__fakeDocs['farms/kenokip'].settings.calendar);
  ok(cal && cal.observances.valentines===false && cal.customCelebrations.length===1 && cal.customCelebrations[0].md==='08-20', 'settings: toggles and a farm anniversary are saved');
  await b.act('nav:calendar'); await b.page.waitForTimeout(300);
  ok(/Farm anniversary \(test\)/.test(await b.page.$eval('[data-action="cal-day:2026-08-20"]', e => e.textContent)), 'settings: the anniversary shows on the calendar');
  ok(b.errors.length===0, 'events/settings: no errors ('+b.errors.join(' | ')+')');
  await b.ctx.close();

  b = await boot(browser, { time: at('2026-08-03'), pre:'window.__CLAIMS={role:"employee",jobTitle:"farmhand",name:"Kip Test"}; window.__UID="t_kip";',
    events:[{ id:'ev1', title:'Farm open day (test)', date:'2026-08-05', category:'farm', remindDays:'' }] });
  await b.act('nav:calendar'); await b.page.waitForTimeout(400);
  ok(/Farm open day/.test(await b.page.$eval('[data-action="cal-day:2026-08-05"]', e => e.textContent).catch(() => '')), 'employee: sees farm events on the calendar');
  ok(!(await b.has('.topbar-actions [data-action="farm-event-new"]')), 'employee: no "Add event"');
  await b.act('nav:settings'); await b.page.waitForTimeout(300);
  ok(!(await b.has('#calendar-settings')), 'employee: no calendar settings');
  ok(await b.has('.bday-prefs'), 'employee: has their own birthday preferences');
  ok(b.errors.length===0, 'employee: no errors ('+b.errors.join(' | ')+')');
  await b.ctx.close();

  // Without the new server functions (not yet deployed), the app still works.
  b = await boot(browser, { time: at('2026-07-08'), celebError:true });
  ok(/Good morning/.test(await b.text('#overview-greeting h2')), 'fallback: the dashboard works if the server functions are not deployed yet');
  ok(b.errors.length===0, 'fallback: no errors ('+b.errors.join(' | ')+')');
  await b.ctx.close();

  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
