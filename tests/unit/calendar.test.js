// Calendar engine (js/calendar-core.js, shared with functions/calendarCore.js):
// holidays with fixed and moving dates, the Sunday rule, Eid estimates and
// confirmed dates, birthdays on 29 February, year ends, the farm's time zone
// around midnight, and seasons.
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
const C = require('../../js/calendar-core.js');
const root = path.join(__dirname, '..', '..');

ok(fs.readFileSync(path.join(root,'js/calendar-core.js'),'utf8') === fs.readFileSync(path.join(root,'functions/calendarCore.js'),'utf8'),
  'the app and the Cloud Functions use the same calendar file');

// Easter moves every year.
ok(C.easter(2025)==='2025-04-20' && C.easter(2026)==='2026-04-05' && C.easter(2027)==='2027-03-28' && C.easter(2038)==='2038-04-25', 'Easter Sunday is calculated correctly for several years');
const h26 = C.holidaysForYear(2026, {});
const on = (list, key) => (list.find(h => h.key===key)||{}).date;
ok(on(h26,'goodfriday')==='2026-04-03' && on(h26,'eastermonday')==='2026-04-06', 'Good Friday and Easter Monday follow Easter');
ok(on(h26,'madaraka')==='2026-06-01' && on(h26,'mashujaa')==='2026-10-20' && on(h26,'jamhuri')==='2026-12-12' && on(h26,'christmas')==='2026-12-25' && on(h26,'boxing')==='2026-12-26' && on(h26,'labour')==='2026-05-01' && on(h26,'newyear')==='2026-01-01', 'fixed-date Kenyan public holidays are on their dates');
ok(h26.filter(h=>h.kind==='public' && !/observed/.test(h.key)).length===12, 'twelve public holidays in 2026 (ten fixed and Easter, plus two Eids)');

// Eid: estimated from the Umm al-Qura calendar, replaced by the gazetted date.
const fitr26 = h26.find(h=>h.key==='eidfitr'), adha26 = h26.find(h=>h.key==='eidadha');
ok(fitr26 && fitr26.estimated && fitr26.date==='2026-03-20', 'Eid al-Fitr 2026 is estimated (20 March) and marked as an estimate');
ok(adha26 && adha26.estimated && adha26.date==='2026-05-27', 'Eid al-Adha 2026 is estimated (27 May)');
ok(on(C.holidaysForYear(2025,{}),'eidfitr')==='2025-03-30' && on(C.holidaysForYear(2027,{}),'eidfitr')==='2027-03-09', 'Eid al-Fitr moves each year (2025, 2027)');
const conf = C.holidaysForYear(2026, {eidDates:{'2026':{eidfitr:'2026-03-21'}}}).find(h=>h.key==='eidfitr');
ok(conf.date==='2026-03-21' && conf.confirmed && !conf.estimated, 'an administrator-entered Eid date replaces the estimate');
ok(on(C.holidaysForYear(2027, {eidDates:{'2026':{eidfitr:'2026-03-21'}}}),'eidfitr')==='2027-03-09', 'a confirmed date for one year does not change the next');

// The Sunday rule.
const h25 = C.holidaysForYear(2025, {});
ok(h25.some(h=>h.key==='madaraka-observed' && h.date==='2025-06-02'), 'Madaraka Day on Sunday 1 June 2025 gives Monday 2 June as a holiday');
ok(!h26.some(h=>h.key==='madaraka-observed'), 'no extra Monday when the holiday is not on a Sunday');
ok(C.holidaysForYear(2033,{}).some(h=>h.key==='christmas-observed' && h.date==='2033-12-27'), 'Christmas on a Sunday (2033): Boxing Day is Monday, so the extra day is Tuesday 27 December');

// Awareness days are separate and can be switched off.
ok(h26.some(h=>h.key==='foodday' && h.kind==='observance' && h.date==='2026-10-16'), 'World Food Day is an awareness day, not a public holiday');
ok(on(h26,'eggday')==='2026-10-09' && on(C.holidaysForYear(2027,{}),'eggday')==='2027-10-08', 'World Egg Day is the second Friday of October');
ok(!C.holidaysForYear(2026,{observances:{valentines:false}}).some(h=>h.key==='valentines'), "Valentine's Day can be switched off");
ok(!C.holidaysForYear(2026,{disabledHolidays:['mazingira']}).some(h=>h.key==='mazingira'), 'a public holiday can be switched off by the administrator');
ok(C.holidaysForYear(2026,{holidayMessages:{jamhuri:'Our own words'}}).find(h=>h.key==='jamhuri').message==='Our own words', 'an administrator can change a holiday message');
ok(C.holidaysForYear(2026,{country:'UG'}).filter(h=>h.kind==='public').length===2, 'another country gets only New Year and Christmas, plus its own custom days');

// Custom celebrations.
const cust = C.holidaysForYear(2026,{customCelebrations:[{id:'anniv',name:'Farm anniversary',md:'08-15',sinceYear:2019,message:'Seven years!'},{id:'launch',name:'Shop launch',date:'2026-09-01',recurring:false},{id:'off',name:'Hidden',md:'01-05',enabled:false}]});
ok(cust.some(h=>h.key==='custom-anniv' && h.date==='2026-08-15' && h.kind==='company' && h.years===7), 'a yearly farm celebration repeats and counts its years');
ok(cust.some(h=>h.key==='custom-launch' && h.date==='2026-09-01') && !C.holidaysForYear(2027,{customCelebrations:[{id:'launch',name:'Shop launch',date:'2026-09-01',recurring:false}]}).some(h=>h.key==='custom-launch'), 'a one-off celebration appears only in its year');
ok(!cust.some(h=>h.name==='Hidden'), 'a switched-off celebration is hidden');

// Birthdays: day and month only; 29 February; year ends.
ok(C.birthdayOn('12-22','2026-12-22') && !C.birthdayOn('12-22','2026-12-23'), 'a birthday matches its day');
ok(C.birthdayOn('02-29','2027-02-28') && !C.birthdayOn('02-29','2028-02-28') && C.birthdayOn('02-29','2028-02-29'), '29 February birthdays fall on 28 February outside leap years');
const n1 = C.nextOccurrence('01-02','2026-12-30');
ok(n1.iso==='2027-01-02' && n1.days===3, 'the next birthday crosses into the new year correctly');
ok(C.nextOccurrence('12-30','2026-12-30').days===0, 'a birthday today is 0 days away');
ok(C.nextOccurrence('02-29','2027-03-01').iso==='2028-02-29', 'the next 29 February birthday is in the leap year');
ok(C.isLeap(2028) && !C.isLeap(2100) && C.isLeap(2000), 'leap years follow the Gregorian rule');
ok(C.addDays('2028-02-28',1)==='2028-02-29' && C.addDays('2027-02-28',1)==='2027-03-01' && C.addDays('2026-12-31',1)==='2027-01-01', 'date arithmetic handles leap days and year ends');

// The farm's time zone around midnight.
ok(C.todayIn('Africa/Nairobi', new Date('2026-06-14T21:30:00Z'))==='2026-06-15', 'at 00:30 in Nairobi it is already the next day there');
ok(C.todayIn('Africa/Nairobi', new Date('2026-06-14T20:59:00Z'))==='2026-06-14', 'at 23:59 in Nairobi it is still the same day');
ok(C.todayIn('America/New_York', new Date('2026-06-15T02:00:00Z'))==='2026-06-14', 'another time zone can be used if the farm moves');
ok(C.validTimeZone('Africa/Nairobi') && !C.validTimeZone('Mars/Olympus'), 'time zones are checked before use');

// Seasons.
const s1 = C.seasonFor('2026-12-22');
ok(s1.key==='short-rains' && s1.startedOn==='2026-10-01' && s1.next.key==='warm-dry' && s1.nextOn==='2027-01-01', 'late December is in the short rains, with the warm dry season next');
ok(C.seasonFor('2026-04-10').key==='long-rains' && C.seasonFor('2026-07-01').key==='cool-dry' && C.seasonFor('2026-02-01').key==='warm-dry', 'each default season covers its months');
ok(C.seasonFor('2026-03-15').day===1, 'the first day of a season is day 1');
const custom = [{key:'wet',name:'Wet',start:'04-01',type:'rain'},{key:'dry',name:'Dry',start:'11-01',type:'dry'}];
ok(C.seasonFor('2026-02-01', custom).key==='dry' && C.seasonFor('2026-02-01', custom).startedOn==='2025-11-01', 'administrator-defined seasons work across the year end');
ok(C.seasonStartsBetween('2026-12-01','2027-01-31').some(x=>x.date==='2027-01-01'), 'season changes appear on the calendar');
ok(C.festiveTheme('2026-12-22')==='christmas' && C.festiveTheme('2026-12-30')==='christmas' && C.festiveTheme('2026-07-01')===null, 'the Christmas theme runs from 15 to 30 December');
ok(C.festiveTheme('2026-12-31')==='newyear' && C.festiveTheme('2027-01-03')==='newyear' && C.festiveTheme('2027-01-04')===null, 'from 31 December to 3 January it is New Year only (Christmas dropped)');
ok(C.occasionsBetween('2026-12-20','2027-01-05',{}).map(h=>h.key).join(',')==='christmas,boxing,newyear', 'holidays are found across a year end');
