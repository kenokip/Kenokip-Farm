/* Kenokip Farm — calendar engine.
 *
 * One file, used in two places: the app loads it as js/calendar-core.js
 * (window.KFCal) and the Cloud Functions load an identical copy as
 * functions/calendarCore.js (require). tests/unit/calendar.test.js checks
 * the two copies stay byte-for-byte the same, so the app and the daily
 * reminders always agree on what day it is and which holidays fall when.
 *
 * Everything works on plain 'YYYY-MM-DD' strings for a given time zone
 * (the farm's, Africa/Nairobi by default), so a birthday or holiday never
 * shifts because a phone is set to another zone, and arithmetic is done at
 * midday UTC, which no daylight-saving change can push across a date line.
 *
 * Holidays:
 *  - Fixed-date Kenyan public holidays come from the Public Holidays Act
 *    (as amended in 2024, which added Mazingira Day on 10 October).
 *  - Good Friday and Easter Monday are calculated (Gregorian Easter).
 *  - Eid al-Fitr and Eid al-Adha move every year and are confirmed by the
 *    government close to the day, after the moon is sighted. They are
 *    ESTIMATED from the Umm al-Qura calendar built into the browser/Node
 *    (Intl), marked `estimated`, and replaced by the date an administrator
 *    enters in Settings once it is gazetted. Nothing about them is
 *    hard-coded for particular years.
 *  - When a public holiday falls on a Sunday, the Monday after is also a
 *    holiday in Kenya; that Monday is listed as "(observed)".
 *  - Awareness days (Valentine's Day, World Food Day…) are separate from
 *    public holidays and each can be switched off.
 * A holiday never means the farm is closed: the app only shows it.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.KFCal = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_TZ = 'Africa/Nairobi';
  var ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  var MD_RE = /^(\d{2})-(\d{2})$/;

  // ---------- plain date arithmetic on 'YYYY-MM-DD' ----------
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toUTC(iso) {
    var m = ISO_RE.exec(String(iso || ''));
    if (!m) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12));
  }
  function fromUTC(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function isoOf(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  function validISO(iso) {
    var d = toUTC(iso);
    return !!d && fromUTC(d) === iso;
  }
  function addDays(iso, n) { var d = toUTC(iso); d.setUTCDate(d.getUTCDate() + n); return fromUTC(d); }
  function diffDays(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 86400000); } // b - a
  function weekday(iso) { return toUTC(iso).getUTCDay(); } // 0 = Sunday
  function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
  function md(iso) { return String(iso).slice(5, 10); }
  function yearOf(iso) { return +String(iso).slice(0, 4); }

  // ---------- "now" in a time zone ----------
  var fmtCache = {};
  function zoneFormatter(tz) {
    if (!fmtCache[tz]) {
      fmtCache[tz] = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      });
    }
    return fmtCache[tz];
  }
  function validTimeZone(tz) {
    try { zoneFormatter(String(tz)); return true; } catch (e) { return false; }
  }
  // { iso:'YYYY-MM-DD', hour, minute } for the given instant in `tz`.
  function nowIn(tz, date) {
    var f;
    try { f = zoneFormatter(tz || DEFAULT_TZ); } catch (e) { f = zoneFormatter(DEFAULT_TZ); }
    var parts = {};
    f.formatToParts(date || new Date()).forEach(function (p) { parts[p.type] = p.value; });
    return { iso: parts.year + '-' + parts.month + '-' + parts.day, hour: +parts.hour % 24, minute: +parts.minute };
  }
  function todayIn(tz, date) { return nowIn(tz, date).iso; }

  // ---------- birthdays (day and month only — never the year) ----------
  // 29 February birthdays are celebrated on 28 February in other years.
  function birthdayOn(monthDay, iso) {
    if (!MD_RE.test(String(monthDay || ''))) return false;
    if (monthDay === '02-29' && !isLeap(yearOf(iso))) return md(iso) === '02-28';
    return md(iso) === monthDay;
  }
  // Next date on/after `fromIso` that this month-day falls on.
  function nextOccurrence(monthDay, fromIso) {
    if (!MD_RE.test(String(monthDay || ''))) return null;
    var y = yearOf(fromIso);
    for (var i = 0; i < 2; i++) {
      var yy = y + i;
      var iso = (monthDay === '02-29' && !isLeap(yy)) ? isoOf(yy, 2, 28) : yy + '-' + monthDay;
      if (iso >= fromIso) return { iso: iso, days: diffDays(fromIso, iso) };
    }
    return null;
  }

  // ---------- Easter (Anonymous Gregorian algorithm) ----------
  function easter(y) {
    var a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    var f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    var h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    var l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    var month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return isoOf(y, month, day);
  }

  // ---------- Islamic (Umm al-Qura) dates, from the built-in Intl calendar ----------
  var hijriCache = {};
  function hijriYearMap(y) {
    if (hijriCache[y]) return hijriCache[y];
    var map = {};
    var f;
    try {
      f = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { timeZone: 'UTC', month: 'numeric', day: 'numeric' });
      if (f.resolvedOptions().calendar !== 'islamic-umalqura') f = null;
    } catch (e) { f = null; }
    if (f) {
      for (var iso = isoOf(y, 1, 1); yearOf(iso) === y; iso = addDays(iso, 1)) {
        var p = {};
        f.formatToParts(toUTC(iso)).forEach(function (x) { p[x.type] = x.value; });
        map[(+p.month) + '/' + (+p.day)] = iso;
      }
    }
    hijriCache[y] = map;
    return map;
  }
  // Gregorian date in year `y` of a given Hijri month/day, or null.
  function hijriInYear(y, hMonth, hDay) { return hijriYearMap(y)[hMonth + '/' + hDay] || null; }

  // ---------- holiday catalogue ----------
  // kind: 'public' (a Kenyan public holiday), 'observance' (an awareness or
  // cultural day; each can be switched off). theme: the visual treatment.
  var KE_FIXED = [
    { key: 'newyear', md: '01-01', name: "New Year's Day", theme: 'newyear',
      greeting: 'Happy New Year!', message: 'Welcome to another year of growth, innovation and success.' },
    { key: 'labour', md: '05-01', name: 'Labour Day', theme: 'labour',
      greeting: 'Happy Labour Day!', message: 'Thank you to everyone whose work keeps Kenokip Farm growing.' },
    { key: 'madaraka', md: '06-01', name: 'Madaraka Day', theme: 'national',
      greeting: 'Happy Madaraka Day!', message: "Celebrating our nation's journey and progress." },
    { key: 'mazingira', md: '10-10', name: 'Mazingira Day', theme: 'green',
      greeting: 'Happy Mazingira Day!', message: 'A day to care for the land, water and trees that our farm depends on.' },
    { key: 'mashujaa', md: '10-20', name: 'Mashujaa Day', theme: 'national',
      greeting: 'Happy Mashujaa Day!', message: 'Honouring the heroes who shaped Kenya.' },
    { key: 'jamhuri', md: '12-12', name: 'Jamhuri Day', theme: 'national',
      greeting: 'Happy Jamhuri Day!', message: 'Celebrating the Republic of Kenya and everything we build together.' },
    { key: 'christmas', md: '12-25', name: 'Christmas Day', theme: 'christmas',
      greeting: 'Merry Christmas!', message: 'Wishing you a joyful festive season from the Kenokip Farm family.' },
    { key: 'boxing', md: '12-26', name: 'Boxing Day', theme: 'christmas',
      greeting: 'Happy Boxing Day!', message: 'Enjoy the festive season with family and friends.' }
  ];
  var OBSERVANCES = [
    { key: 'valentines', md: '02-14', name: "Valentine's Day", theme: 'love', message: 'A day to appreciate the people we care about.' },
    { key: 'womensday', md: '03-08', name: "International Women's Day", theme: 'violet', message: 'Celebrating the women of Kenokip Farm and their achievements.' },
    { key: 'waterday', md: '03-22', name: 'World Water Day', theme: 'water', message: 'Every drop counts on a farm: check troughs, tanks and pipes for leaks.' },
    { key: 'milkday', md: '06-01', name: 'World Milk Day', theme: 'water', message: 'Celebrating the dairy farmers and the milk they produce.' },
    { key: 'environmentday', md: '06-05', name: 'World Environment Day', theme: 'green', message: 'Healthy soil, clean water and trees make a healthy farm.' },
    { key: 'animalday', md: '10-04', name: 'World Animal Day', theme: 'green', message: 'Thank you for the care you give every animal on the farm.' },
    { key: 'eggday', rule: 'eggday', name: 'World Egg Day', theme: 'gold', message: 'Celebrating the humble egg and the hens that lay it.' },
    { key: 'foodday', md: '10-16', name: 'World Food Day', theme: 'green', message: 'Farms like ours put food on tables. Thank you for your part in it.' }
  ];
  var OBSERVANCE_KEYS = OBSERVANCES.map(function (o) { return o.key; });
  var PUBLIC_KEYS = KE_FIXED.map(function (h) { return h.key; }).concat(['goodfriday', 'eastermonday', 'eidfitr', 'eidadha']);

  // World Egg Day: the second Friday of October.
  function secondFridayOfOctober(y) {
    var iso = isoOf(y, 10, 1);
    var off = (5 - weekday(iso) + 7) % 7;
    return addDays(iso, off + 7);
  }

  function normConfig(cfg) {
    cfg = cfg || {};
    return {
      country: cfg.country || 'KE',
      disabled: Array.isArray(cfg.disabledHolidays) ? cfg.disabledHolidays : [],
      observances: cfg.observances || {},
      eid: cfg.eidDates || {},
      messages: cfg.holidayMessages || {},
      custom: Array.isArray(cfg.customCelebrations) ? cfg.customCelebrations : []
    };
  }
  function observanceOn(c, key) { return c.observances[key] !== false; }

  // Every holiday, awareness day and custom celebration in year `y`.
  function holidaysForYear(y, cfg) {
    var c = normConfig(cfg), out = [];
    function push(h, iso, extra) {
      if (!iso || !validISO(iso)) return;
      var msg = c.messages[h.key];
      out.push(Object.assign({
        date: iso, key: h.key, name: h.name, kind: h.kind, theme: h.theme || 'gold',
        greeting: h.greeting || ('Happy ' + h.name + '!'),
        message: (typeof msg === 'string' && msg.trim()) ? msg.trim() : (h.message || '')
      }, extra || {}));
    }
    if (c.country === 'KE') {
      KE_FIXED.forEach(function (h) {
        if (c.disabled.indexOf(h.key) === -1) push(Object.assign({ kind: 'public' }, h), y + '-' + h.md);
      });
      var e = easter(y);
      if (c.disabled.indexOf('goodfriday') === -1) push({ key: 'goodfriday', name: 'Good Friday', kind: 'public', theme: 'easter', greeting: 'A peaceful Good Friday', message: 'Wishing you and your family a peaceful Easter weekend.' }, addDays(e, -2));
      if (c.disabled.indexOf('eastermonday') === -1) push({ key: 'eastermonday', name: 'Easter Monday', kind: 'public', theme: 'easter', greeting: 'Happy Easter!', message: 'Wishing you joy and renewal this Easter.' }, addDays(e, 1));
      // Eid: an administrator-entered (gazetted) date wins; otherwise an estimate.
      [['eidfitr', 'Eid al-Fitr', 10, 1], ['eidadha', 'Eid al-Adha', 12, 10]].forEach(function (x) {
        if (c.disabled.indexOf(x[0]) !== -1) return;
        var set = c.eid[String(y)] && c.eid[String(y)][x[0]];
        var h = { key: x[0], name: x[1], kind: 'public', theme: 'eid', greeting: 'Eid Mubarak!', message: 'Wishing peace, joy and blessings to everyone celebrating.' };
        if (set && validISO(set) && yearOf(set) === y) push(h, set, { confirmed: true });
        else {
          var est = hijriInYear(y, x[2], x[3]);
          if (est) push(h, est, { estimated: true });
        }
      });
      // A public holiday on a Sunday gives the Monday after as a holiday.
      // If that Monday is already a holiday (Christmas on a Sunday, then
      // Boxing Day), the extra day moves to the next free weekday.
      var taken = {};
      out.forEach(function (h) { if (h.kind === 'public') taken[h.date] = true; });
      out.filter(function (h) { return h.kind === 'public' && weekday(h.date) === 0; }).forEach(function (h) {
        var mon = addDays(h.date, 1);
        while (taken[mon]) mon = addDays(mon, 1);
        if (yearOf(mon) !== y) return;
        taken[mon] = true;
        out.push(Object.assign({}, h, { date: mon, key: h.key + '-observed', name: h.name + ' (observed)', observedFor: h.date }));
      });
    } else {
      // Other countries: only the near-universal days; add the rest as
      // custom celebrations in Settings.
      KE_FIXED.filter(function (h) { return h.key === 'newyear' || h.key === 'christmas'; }).forEach(function (h) {
        if (c.disabled.indexOf(h.key) === -1) push(Object.assign({ kind: 'public' }, h), y + '-' + h.md);
      });
    }
    OBSERVANCES.forEach(function (o) {
      if (!observanceOn(c, o.key)) return;
      var iso = o.rule === 'eggday' ? secondFridayOfOctober(y) : y + '-' + o.md;
      push(Object.assign({ kind: 'observance' }, o), iso);
    });
    c.custom.forEach(function (cc) {
      if (!cc || !cc.name || cc.enabled === false) return;
      var iso = null;
      if (cc.recurring !== false && MD_RE.test(cc.md || '')) iso = (cc.md === '02-29' && !isLeap(y)) ? isoOf(y, 2, 28) : y + '-' + cc.md;
      else if (validISO(cc.date || '') && yearOf(cc.date) === y) iso = cc.date;
      if (!iso) return;
      var years = (cc.sinceYear && +cc.sinceYear < y) ? (y - +cc.sinceYear) : 0;
      push({ key: 'custom-' + (cc.id || cc.name), name: cc.name, kind: 'company', theme: cc.theme || 'gold',
        greeting: cc.greeting || ('Happy ' + cc.name + '!'), message: cc.message || '' }, iso, years ? { years: years } : null);
    });
    out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return out;
  }
  var yearCache = {};
  function cacheKey(y, cfg) { return y + '|' + JSON.stringify(cfg || {}); }
  function holidaysCached(y, cfg) {
    var k = cacheKey(y, cfg);
    if (!yearCache[k]) yearCache[k] = holidaysForYear(y, cfg);
    return yearCache[k];
  }
  function occasionsOn(iso, cfg) { return holidaysCached(yearOf(iso), cfg).filter(function (h) { return h.date === iso; }); }
  // Occasions from `fromIso` (inclusive) for `days` days, across year ends.
  function occasionsBetween(fromIso, toIso, cfg) {
    var out = [];
    for (var y = yearOf(fromIso); y <= yearOf(toIso); y++) {
      holidaysCached(y, cfg).forEach(function (h) { if (h.date >= fromIso && h.date <= toIso) out.push(h); });
    }
    return out;
  }

  // ---------- seasons ----------
  // Broad patterns, not forecasts: rainfall varies by region and year.
  var DEFAULT_SEASONS = [
    { key: 'warm-dry', name: 'Warm, dry season', start: '01-01', type: 'dry',
      note: 'Often warmer and drier in many areas.',
      tips: ['Check water troughs and drinkers twice a day.', 'Give birds and animals shade during the hottest hours.', 'Watch for heat stress: panting, wings held out, lower feed intake.'] },
    { key: 'long-rains', name: 'Long rains', start: '03-15', type: 'rain',
      note: 'The long-rains period in many parts of Kenya.',
      tips: ['Inspect roofs, gutters and housing for leaks before heavy rain.', 'Keep litter and bedding dry to prevent disease.', 'Clear drainage around pens and store feed off the floor.'] },
    { key: 'cool-dry', name: 'Cool, dry season', start: '06-01', type: 'cool',
      note: 'Generally cooler and often drier.',
      tips: ['Keep chicks and young animals warm at night.', 'Close draughts in housing while keeping air moving.', 'Plan fodder and feed stocks for the drier months.'] },
    { key: 'short-rains', name: 'Short rains', start: '10-01', type: 'rain',
      note: 'The short-rains period in many parts of Kenya.',
      tips: ['Check housing and water tanks before the rains start.', 'Watch for damp-related illness in birds and calves.', 'Harvest rainwater where you can.'] }
  ];
  function normSeasons(list) {
    var ok = (Array.isArray(list) ? list : []).filter(function (s) { return s && s.name && MD_RE.test(s.start || '') && s.enabled !== false; });
    if (!ok.length) ok = DEFAULT_SEASONS;
    return ok.slice().sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; });
  }
  // The season `iso` falls in, with the date it started and how many days ago.
  function seasonFor(iso, list) {
    var s = normSeasons(list), m = md(iso), y = yearOf(iso), cur = null;
    s.forEach(function (x) { if (x.start <= m) cur = x; });
    var startIso;
    if (cur) startIso = y + '-' + cur.start;
    else { cur = s[s.length - 1]; startIso = (y - 1) + '-' + cur.start; }
    var idx = s.indexOf(cur), next = s[(idx + 1) % s.length];
    var nextIso = next.start > cur.start ? y + '-' + next.start : (yearOf(startIso) + 1) + '-' + next.start;
    if (nextIso <= iso) nextIso = (yearOf(nextIso) + 1) + '-' + next.start;
    return Object.assign({}, cur, { startedOn: startIso, day: diffDays(startIso, iso) + 1, next: next, nextOn: nextIso, daysToNext: diffDays(iso, nextIso) });
  }
  // Season start dates between two dates (for the calendar).
  function seasonStartsBetween(fromIso, toIso, list) {
    var out = [];
    normSeasons(list).forEach(function (s) {
      for (var y = yearOf(fromIso); y <= yearOf(toIso); y++) {
        var iso = y + '-' + s.start;
        if (iso >= fromIso && iso <= toIso) out.push({ date: iso, season: s });
      }
    });
    return out;
  }

  // ---------- festive periods (visual themes, not holidays) ----------
  // Christmas from 15 to 30 December; from 31 December to 3 January it is
  // New Year only (Christmas is dropped on New Year's Eve).
  function festiveTheme(iso) {
    var m = md(iso);
    if (m >= '12-31' || m <= '01-03') return 'newyear';
    if (m >= '12-15' && m <= '12-30') return 'christmas';
    return null;
  }

  return {
    DEFAULT_TZ: DEFAULT_TZ,
    DEFAULT_SEASONS: DEFAULT_SEASONS,
    OBSERVANCES: OBSERVANCES.map(function (o) { return { key: o.key, name: o.name }; }),
    OBSERVANCE_KEYS: OBSERVANCE_KEYS,
    PUBLIC_HOLIDAYS: KE_FIXED.map(function (h) { return { key: h.key, name: h.name }; }).concat([
      { key: 'goodfriday', name: 'Good Friday' }, { key: 'eastermonday', name: 'Easter Monday' },
      { key: 'eidfitr', name: 'Eid al-Fitr' }, { key: 'eidadha', name: 'Eid al-Adha' }]),
    PUBLIC_KEYS: PUBLIC_KEYS,
    validISO: validISO, addDays: addDays, diffDays: diffDays, weekday: weekday, isLeap: isLeap,
    nowIn: nowIn, todayIn: todayIn, validTimeZone: validTimeZone,
    birthdayOn: birthdayOn, nextOccurrence: nextOccurrence,
    easter: easter, hijriInYear: hijriInYear,
    holidaysForYear: holidaysCached, occasionsOn: occasionsOn, occasionsBetween: occasionsBetween,
    seasonFor: seasonFor, seasonStartsBetween: seasonStartsBetween, normSeasons: normSeasons,
    festiveTheme: festiveTheme
  };
});
