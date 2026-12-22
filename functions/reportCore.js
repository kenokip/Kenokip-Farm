// Automated farm reports — the pure part: reporting periods, the figures,
// who may see what, and the email / text / PDF layouts. No Firestore and no
// email sending here (see reports.js), so every rule can be unit-tested.
//
// Figures come only from the farm's own records (the same shapes the app
// writes). Where nothing was recorded the report says "Not recorded"
// instead of showing a zero it cannot vouch for; a zero is shown only when
// it is established (e.g. no sales were entered, so recorded sales are 0).
'use strict';

const TZ = 'Africa/Nairobi';          // EAT, UTC+3, no daylight saving
const NOT = 'Not recorded';
const NONE = 'None recorded';
const C = { forest: '#0B3D2E', emerald: '#1F9D6E', green: '#2D6A4F', gold: '#E9B949', goldDeep: '#B8860B', cream: '#FBF8EF', line: '#E8E3D3', ink: '#1F2A24', grey: '#6B7A70', red: '#B42318', amber: '#B54708', good: '#067647' };

// ---------------------------------------------------------------- periods
function nairobiISO(d) { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d || new Date()); }
function nairobiHM(d) { return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d || new Date()); }
function nairobiDow(d) { const w = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(d || new Date()); return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(w); }
function addDaysISO(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); } // m 1..12
function dayPeriod(iso) { return { kind: 'daily', start: iso, end: iso, key: iso, label: niceDate(iso, true) }; }
// The complete calendar month before the month of `todayIso`.
function previousMonthPeriod(todayIso) {
  let y = Number(todayIso.slice(0, 4)), m = Number(todayIso.slice(5, 7)) - 1;
  if (m === 0) { m = 12; y -= 1; }
  return monthPeriod(y, m);
}
function monthPeriod(y, m) {
  const mm = String(m).padStart(2, '0');
  const start = y + '-' + mm + '-01', end = y + '-' + mm + '-' + String(daysInMonth(y, m)).padStart(2, '0');
  return { kind: 'monthly', start, end, key: y + '-' + mm, label: new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
}
// Monday–Sunday week that ended before `todayIso`.
function previousWeekPeriod(todayIso) {
  const dow = new Date(todayIso + 'T12:00:00Z').getUTCDay();   // 0 Sun
  const lastSunday = addDaysISO(todayIso, -(dow === 0 ? 7 : dow));
  const start = addDaysISO(lastSunday, -6);
  return { kind: 'weekly', start, end: lastSunday, key: 'W' + start, label: niceDate(start) + ' – ' + niceDate(lastSunday) };
}
function niceDate(iso, long) {
  return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', long ? { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' } : { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
function hmToMin(hm) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }

// ---------------------------------------------------------------- settings
const SECTIONS = {
  daily: [['overview', 'Daily farm overview'], ['livestock', 'Livestock operations'], ['feed', 'Feed & inventory'], ['sales', 'Sales & customers'], ['finance', 'Finance'], ['team', 'Team & workforce'], ['alerts', 'Alerts & recommendations']],
  monthly: [['livestock', 'Livestock performance'], ['production', 'Production'], ['sales', 'Sales & customers'], ['feed', 'Feed & inventory'], ['finance', 'Major expenses & costs'], ['activities', 'Completed activities'], ['team', 'Workforce'], ['challenges', 'Challenges'], ['plans', 'Plans for next month']],
};
const DEFAULTS = {
  identity: { senderName: 'Kenokip Farm', senderEmail: 'info@kenokipfarm.co.ke', replyTo: 'enock@kenokipfarm.co.ke', smtpHost: '', smtpPort: 465 },
  daily: { enabled: true, time: '19:00', recipient: 'enock@kenokipfarm.co.ke', pdf: true, sections: {} },
  monthly: { enabled: true, day: 1, time: '08:00', pdf: true, recipients: null, sections: {} },
  weekly: { enabled: false, time: '07:00', recipient: 'enock@kenokipfarm.co.ke' },
  weeklyTeamDigest: false,
};
const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[A-Za-z]{2,}$/;
function cleanEmail(v) { const s = String(v || '').trim().toLowerCase(); return EMAIL_RE.test(s) && s.length <= 120 ? s : ''; }
function cleanTime(v, dflt) { const m = hmToMin(v); return m != null && m < 24 * 60 ? String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0') : dflt; }
function sectionsOn(kind, map) { const out = {}; SECTIONS[kind].forEach(function (s) { out[s[0]] = !(map && map[s[0]] === false); }); return out; }
// Settings with defaults filled in. Anything malformed falls back to the default.
function withDefaults(d) {
  d = d || {};
  const id = Object.assign({}, DEFAULTS.identity, d.identity || {});
  id.senderEmail = cleanEmail(id.senderEmail) || DEFAULTS.identity.senderEmail;
  id.replyTo = cleanEmail(id.replyTo) || DEFAULTS.identity.replyTo;
  id.senderName = String(id.senderName || '').replace(/["<>\r\n]/g, '').trim().slice(0, 60) || DEFAULTS.identity.senderName;
  id.smtpHost = /^[a-z0-9.-]{3,120}$/i.test(String(id.smtpHost || '')) ? String(id.smtpHost).toLowerCase() : '';
  id.smtpPort = [465, 587, 25, 2525].indexOf(Number(id.smtpPort)) !== -1 ? Number(id.smtpPort) : 465;
  const daily = Object.assign({}, DEFAULTS.daily, d.daily || {});
  daily.enabled = daily.enabled !== false; daily.pdf = daily.pdf !== false;
  daily.time = cleanTime(daily.time, DEFAULTS.daily.time);
  daily.recipient = cleanEmail(daily.recipient) || DEFAULTS.daily.recipient;
  daily.sections = sectionsOn('daily', daily.sections);
  const monthly = Object.assign({}, DEFAULTS.monthly, d.monthly || {});
  monthly.enabled = monthly.enabled !== false; monthly.pdf = monthly.pdf !== false;
  monthly.day = Math.min(5, Math.max(1, Math.round(Number(monthly.day) || 1)));
  monthly.time = cleanTime(monthly.time, DEFAULTS.monthly.time);
  monthly.recipients = Array.isArray(monthly.recipients) ? monthly.recipients.filter(function (r) { return r && typeof r.uid === 'string'; }).map(function (r) { return { uid: r.uid.slice(0, 128), tier: TIERS.indexOf(r.tier) !== -1 ? r.tier : 'auto' }; }).slice(0, 200) : null;
  monthly.sections = sectionsOn('monthly', monthly.sections);
  const weekly = Object.assign({}, DEFAULTS.weekly, d.weekly || {});
  weekly.enabled = weekly.enabled === true;
  weekly.time = cleanTime(weekly.time, DEFAULTS.weekly.time);
  weekly.recipient = cleanEmail(weekly.recipient) || daily.recipient;
  return { identity: id, daily, monthly, weekly, weeklyTeamDigest: d.weeklyTeamDigest === true, saved: !!d.updatedAtMs };
}

// ---------------------------------------------------------------- who sees what
// full: the owner / co-administrator — everything except salaries.
// manager: supervisors and Financial Staff — operations, production,
//   inventory and sales, but no expenses, profit, balances or customers' debts.
// general: everyone else — farm performance, team achievements, plans. No money.
const TIERS = ['full', 'manager', 'general'];
function maxTierFor(user) {
  if (!user) return null;
  if (user.role === 'administrator' || user.role === 'coadmin') return 'full';
  if (user.role !== 'employee') return null;                 // not on the team
  return user.jobTitle === 'supervisor' || user.jobTitle === 'financial' ? 'manager' : 'general';
}
// A configured tier can lower what someone gets, never raise it.
function tierFor(user, wanted) {
  const max = maxTierFor(user);
  if (!max) return null;
  if (!wanted || wanted === 'auto') return max;
  return TIERS.indexOf(wanted) >= TIERS.indexOf(max) ? wanted : max;
}
const INACTIVE = { left: 1, suspended: 1 };
// Why someone does not get the monthly report (or '' if they do).
function exclusionReason(user, profile) {
  if (!user) return 'No longer on the team';
  if (user.disabled) return 'Account disabled';
  if (user.inactive || (profile && INACTIVE[profile.employmentStatus])) return 'Not active (' + ((profile && profile.employmentStatus) || 'left') + ')';
  if (!maxTierFor(user)) return 'Not a team member';
  if (!cleanEmail(user.email)) return 'No registered email address';
  return '';
}
// The monthly list: configured people, or by default every active team member.
function monthlyRecipients(settings, users, profiles) {
  const conf = settings.monthly.recipients;
  const list = conf ? conf : Object.keys(users).map(function (uid) { return { uid, tier: 'auto' }; });
  const out = [], skipped = [];
  list.forEach(function (r) {
    const u = users[r.uid], why = exclusionReason(u, profiles && profiles[r.uid]);
    if (why) { skipped.push({ uid: r.uid, name: (u && u.name) || '', reason: why }); return; }
    out.push({ uid: r.uid, email: cleanEmail(u.email), name: u.name || '', tier: tierFor(u, r.tier) });
  });
  return { recipients: out, skipped };
}

// ---------------------------------------------------------------- figures
function inR(iso, s, e) { return !!iso && iso >= s && iso <= e; }
function n(v) { return Number(v) || 0; }
function sum(list, f) { return list.reduce(function (a, x) { return a + n(f ? f(x) : x); }, 0); }
function uniqById(list) { const seen = {}; return (list || []).filter(function (x) { const k = x && x.id; if (!k) return true; if (seen[k]) return false; seen[k] = 1; return true; }); }
function isOwed(x) { return x && x.paymentStatus === 'owed'; }
function paidOf(x, upTo) {
  if (!isOwed(x)) return (!upTo || x.date <= upTo) ? n(x.amount) : 0;
  return Math.min(n(x.amount), sum((x.payments || []).filter(function (p) { return !upTo || !p.date || p.date <= upTo; }), function (p) { return p.amount; }));
}
function balanceOf(x, upTo) { return Math.max(0, Math.round((n(x.amount) - paidOf(x, upTo)) * 100) / 100); }
// Cash actually received / paid out within the period: records paid in full
// on their date, plus part-payments dated inside the period.
function cashIn(list, s, e) {
  return sum(list, function (x) {
    if (!isOwed(x)) return inR(x.date, s, e) ? x.amount : 0;
    return sum((x.payments || []).filter(function (p) { return inR(p.date || x.date, s, e); }), function (p) { return p.amount; });
  });
}
function byKey(list, keyFn, valFn) {
  const m = {}; list.forEach(function (x) { const k = keyFn(x) || 'Other'; m[k] = (m[k] || 0) + n(valFn(x)); });
  return Object.keys(m).map(function (k) { return [k, m[k]]; }).sort(function (a, b) { return b[1] - a[1]; });
}
const SALE_SECTOR = { 'Egg Sales': 'Poultry', 'Bird Sales': 'Poultry', 'Milk Sales': 'Dairy', 'Cattle Sales': 'Dairy', 'Goat & Sheep Sales': 'Goats & sheep', 'Pig Sales': 'Pigs', 'Rabbit Sales': 'Rabbits', 'Horse Sales': 'Horses', 'Crop Sales': 'Crops', 'Manure': 'Other' };
const NON_SALE = { 'M-Pesa / Bank': 1 };     // money moved in, not something sold

// Everything a report needs for one period, from the farm record (`state`,
// with incomes/expenses filled in) and the side collections in `x`:
// attendance, duties, customers' createdDate, farmEvents.
function collect(state, x, s, e) {
  state = state || {}; x = x || {};
  const tray = (state.settings && state.settings.traySize) || 30;
  const eggRecs = (state.eggs || []).filter(function (r) { return inR(r.date, s, e); });
  const eggDays = new Set(eggRecs.map(function (r) { return r.date; })).size;
  const spanDays = Math.round((new Date(e + 'T12:00:00Z') - new Date(s + 'T12:00:00Z')) / 864e5) + 1;
  const eggs = sum(eggRecs, function (r) { return r.total; });
  const eggLoss = sum((state.eggLosses || []).filter(function (r) { return inR(r.date, s, e) && r.reason !== 'sold'; }), function (r) { return r.count; });

  // Poultry population at the end of the period and changes within it.
  let birds = 0, birdsStart = 0, added = 0, died = 0, sold = 0, otherOut = 0; const deaths = [];
  (state.flock || []).forEach(function (b) {
    let c = b.dateAdded && b.dateAdded <= e ? n(b.count) : 0, c0 = b.dateAdded && b.dateAdded < s ? n(b.count) : 0;
    if (!b.resex && inR(b.dateAdded, s, e)) added += n(b.count);
    (b.removals || []).forEach(function (r) {
      if (r.date && r.date <= e) c -= n(r.count);
      if (r.date && r.date < s) c0 -= n(r.count);
      if (r.reason === 'resexed' || !inR(r.date, s, e)) return;
      if (r.reason === 'died' || r.reason === 'predator') { died += n(r.count); deaths.push({ date: r.date, count: n(r.count), cause: r.reason === 'predator' ? 'Predator' : (r.cause || r.note || 'Died') }); }
      else if (r.reason === 'sold') sold += n(r.count);
      else otherOut += n(r.count);
    });
    birds += Math.max(0, c); birdsStart += Math.max(0, c0);
  });
  const hasFlock = (state.flock || []).length > 0;

  // Other livestock: milk, births, deaths and counts.
  const lv = state.livestock || {};
  const cattle = lv.cattle || {};
  const milkRecs = (cattle.journal || []).filter(function (r) { return inR(r.date, s, e); });
  const milk = sum(milkRecs, function (r) { return r.quantity; });
  const milkDays = new Set(milkRecs.map(function (r) { return r.date; })).size;
  const births = [];
  (cattle.calvings || []).forEach(function (c) { if (inR(c.date, s, e)) births.push({ species: 'Cattle', date: c.date, count: (c.calfIds || []).length || 1 }); });
  const services = (cattle.services || []).filter(function (v) { return inR(v.date, s, e); }).length;
  const otherDeaths = [];
  Object.keys(lv).forEach(function (k) {
    const d = lv[k] || {};
    (d.herd || []).forEach(function (h) {
      (h.removals || []).forEach(function (r) { if (inR(r.date, s, e) && (r.reason === 'died' || r.reason === 'predator')) otherDeaths.push({ species: k, date: r.date, count: n(r.count) }); });
    });
    (d.animals || []).forEach(function (a) { if (a.status === 'dead' && inR(a.exitDate || a.deathDate, s, e)) otherDeaths.push({ species: k, date: a.exitDate || a.deathDate, count: 1 }); });
    (d.journal || []).forEach(function (j) { if (k !== 'cattle' && inR(j.date, s, e) && /birth|born|farrow|kid|kindl/i.test(j.type || j.kind || '')) births.push({ species: k, date: j.date, count: n(j.count) || 1 }); });
  });
  const livestockCounts = Object.keys(lv).map(function (k) {
    const d = lv[k] || {};
    const herd = sum(d.herd || [], function (h) { return Math.max(0, n(h.count) - sum((h.removals || []).filter(function (r) { return r.date && r.date <= e; }), function (r) { return r.count; })); });
    const animals = (d.animals || []).filter(function (a) { return !a.status || a.status === 'active' || a.status === 'alive'; }).length;
    return [k, herd + animals];
  }).filter(function (r) { return r[1] > 0; });

  // Health.
  const health = (state.healthRecords || []).filter(function (r) { return inR(r.date, s, e); });
  const vaccinations = health.filter(function (r) { return r.type === 'vaccination' || r.type === 'deworming'; });
  const treatments = health.filter(function (r) { return r.type === 'treatment' || r.type === 'vetvisit'; });
  const incidents = health.filter(function (r) { return r.type === 'illness'; });
  const upcomingHealth = (state.healthRecords || []).filter(function (r) { return r.nextDueDate && r.nextDueDate > e && r.nextDueDate <= addDaysISO(e, 31); })
    .sort(function (a, b) { return a.nextDueDate < b.nextDueDate ? -1 : 1; }).slice(0, 8);

  // Feed and inventory.
  const feedRecs = (state.feedLogs || []).filter(function (r) { return inR(r.date, s, e); });
  const feedKg = sum(feedRecs, function (r) { return r.quantityKg; });
  const fs = state.feedStock || {};
  const restocks = (fs.restocks || []).filter(function (r) { return inR(r.date, s, e); });
  const feedBoughtKg = sum(restocks, function (r) { return r.quantityKg || r.kg; });
  const feedStarted = (fs.restocks || []).length > 0;
  const feedOnHand = feedStarted ? n(fs.onHandKg) : null;
  const feedLowAt = fs.lowStockKg != null ? n(fs.lowStockKg) : 20;
  const feedDaily = feedRecs.length ? feedKg / Math.max(1, new Set(feedRecs.map(function (r) { return r.date; })).size) : 0;
  const lowItems = (state.inventory || []).filter(function (it) { return it.lowAt != null && it.lowAt !== '' && n(it.quantity) <= n(it.lowAt); })
    .map(function (it) { return { name: it.name || 'Item', qty: n(it.quantity), unit: it.unit || '', lowAt: n(it.lowAt) }; });
  if (feedStarted && feedOnHand <= feedLowAt) lowItems.unshift({ name: 'Feed (all types)', qty: Math.round(feedOnHand * 10) / 10, unit: 'kg', lowAt: feedLowAt });

  // Money (deduplicated by record id).
  const incomes = uniqById(state.incomes).filter(function (r) { return inR(r.date, s, e); });
  const expenses = uniqById(state.expenses).filter(function (r) { return inR(r.date, s, e); });
  const sales = incomes.filter(function (r) { return !NON_SALE[r.category]; });
  const allInc = uniqById(state.incomes), allExp = uniqById(state.expenses);
  const income = sum(incomes, function (r) { return r.amount; });
  const expense = sum(expenses, function (r) { return r.amount; });
  const incomePaid = sum(incomes, function (r) { return paidOf(r, e); });
  const expensePaid = sum(expenses, function (r) { return paidOf(r, e); });
  const receivable = allInc.filter(function (r) { return r.date <= e && balanceOf(r, e) > 0; });
  const payable = allExp.filter(function (r) { return r.date <= e && balanceOf(r, e) > 0; });
  const custName = function (r) { const c = r.customerId && (state.customers || []).find(function (c) { return c.id === r.customerId; }); return (c && c.name) || r.customerName || 'Customer (not named)'; };
  const bigExpenses = expenses.slice().sort(function (a, b) { return n(b.amount) - n(a.amount); }).slice(0, 5)
    .map(function (r) { return { date: r.date, category: r.category || 'Other', amount: n(r.amount), owed: balanceOf(r, e) > 0 }; });
  const newCustomers = (state.customers || []).filter(function (c) { return inR(c.createdDate || (c.createdAtMs ? nairobiISO(new Date(c.createdAtMs)) : ''), s, e); });

  // Team (from the HR collections the server reads).
  const att = (x.attendance || []).filter(function (a) { return inR(a.date, s, e); });
  const attBy = {}; att.forEach(function (a) { attBy[a.status] = (attBy[a.status] || 0) + 1; });
  const duties = x.duties || [];
  const startMs = new Date(s + 'T00:00:00+03:00').getTime(), endMs = new Date(e + 'T23:59:59.999+03:00').getTime();
  const dutiesDone = duties.filter(function (d) { return d.status === 'done' && d.doneAtMs >= startMs && d.doneAtMs <= endMs; });
  const dutiesOpen = duties.filter(function (d) { return d.status !== 'done'; });
  const dutiesOverdue = dutiesOpen.filter(function (d) { return d.dueDate && d.dueDate <= e; });
  const events = (x.farmEvents || state.farmEvents || []).filter(function (v) { return inR(v.date, s, e); });
  const nextEvents = (x.farmEvents || state.farmEvents || []).filter(function (v) { return v.date > e && v.date <= addDaysISO(e, 31); }).sort(function (a, b) { return a.date < b.date ? -1 : 1; }).slice(0, 8);

  // Daily egg series (for the monthly chart): only days with a record.
  const eggSeries = {};
  eggRecs.forEach(function (r) { eggSeries[r.date] = (eggSeries[r.date] || 0) + n(r.total); });

  return {
    s, e, spanDays, tray,
    eggs: eggRecs.length ? eggs : null, eggDays, eggLoss, eggSeries, trays: Math.floor(eggs / tray),
    hasFlock, birds: hasFlock ? birds : null, birdsStart: hasFlock ? birdsStart : null, added, died, sold, otherOut, deaths,
    milk: milkRecs.length ? milk : null, milkDays, births, services, otherDeaths, livestockCounts,
    health: health.length, vaccinations, treatments, incidents, upcomingHealth,
    feedKg: feedRecs.length ? feedKg : null, feedBoughtKg, restocks: restocks.length, feedOnHand, feedLowAt, feedDaysLeft: feedOnHand != null && feedDaily > 0 ? Math.floor(feedOnHand / feedDaily) : null, lowItems,
    income, expense, net: income - expense, incomePaid, incomeOwed: income - incomePaid, expensePaid, expenseOwed: expense - expensePaid,
    cashIn: cashIn(allInc, s, e), cashOut: cashIn(allExp, s, e), salesCount: sales.length, salesTotal: sum(sales, function (r) { return r.amount; }),
    salesByProduct: byKey(sales, function (r) { return r.category; }, function (r) { return r.amount; }),
    salesBySector: byKey(sales, function (r) { return SALE_SECTOR[r.category] || 'Other'; }, function (r) { return r.amount; }),
    incomeByCat: byKey(incomes, function (r) { return r.category; }, function (r) { return r.amount; }),
    expenseByCat: byKey(expenses, function (r) { return r.category; }, function (r) { return r.amount; }),
    bigExpenses, receivableTotal: sum(receivable, function (r) { return balanceOf(r, e); }), payableTotal: sum(payable, function (r) { return balanceOf(r, e); }),
    receivableTop: byKey(receivable, custName, function (r) { return balanceOf(r, e); }).slice(0, 6),
    overdueReceivable: sum(receivable.filter(function (r) { return r.dueDate && r.dueDate < e; }), function (r) { return balanceOf(r, e); }),
    customersActive: new Set(sales.map(function (r) { return r.customerId || r.customerName || ''; }).filter(Boolean)).size,
    newCustomers: newCustomers.length,
    attendanceRecorded: att.length > 0, attBy, attendancePeople: new Set(att.map(function (a) { return a.uid; })).size,
    dutiesDone: dutiesDone.length, dutiesOpen: dutiesOpen.length, dutiesOverdue: dutiesOverdue.map(function (d) { return { title: d.title || 'Duty', dueDate: d.dueDate }; }),
    events, nextEvents,
  };
}

// ---------------------------------------------------------------- formatting
function kes(v) { return 'KSh ' + Math.round(n(v)).toLocaleString('en-KE'); }
function signedKes(v) { return (v < 0 ? '− ' : '') + kes(Math.abs(v)); }
function num(v) { return Math.round(n(v)).toLocaleString('en-KE'); }
function one(v) { return (Math.round(n(v) * 10) / 10).toLocaleString('en-KE'); }
function orNot(v, f) { return v == null ? NOT : f(v); }
const SPECIES = { cattle: 'Dairy cattle', goatsheep: 'Goats & sheep', pigs: 'Pigs', rabbits: 'Rabbits', horses: 'Horses' };
function sp(k) { return SPECIES[k] || k; }

// Alerts from the figures (never from guesses). level: urgent | warn | info
function alertsFor(c, kind, tier) {
  const out = [];
  const mortalityPct = c.birdsStart ? (c.died / Math.max(1, c.birdsStart)) * 100 : 0;
  const mortalityLimit = kind === 'daily' ? 0.5 : 3;
  if (c.died && mortalityPct >= mortalityLimit) out.push(['urgent', 'Unusual poultry mortality: ' + num(c.died) + ' birds died (' + one(mortalityPct) + '% of the flock). Check for disease and inform the vet.']);
  else if (c.died) out.push(['warn', num(c.died) + ' bird' + (c.died === 1 ? '' : 's') + ' died' + (kind === 'daily' ? ' today.' : ' this month.')]);
  c.otherDeaths.forEach(function (d) { out.push(['warn', sp(d.species) + ': ' + num(d.count) + ' death' + (d.count === 1 ? '' : 's') + ' recorded on ' + niceDate(d.date) + '.']); });
  if (c.incidents.length) out.push(['urgent', c.incidents.length + ' animal health incident' + (c.incidents.length === 1 ? '' : 's') + ' recorded: ' + c.incidents.slice(0, 3).map(function (r) { return r.title || r.condition || 'illness'; }).join(', ') + '.']);
  c.lowItems.slice(0, 5).forEach(function (it) { out.push(['warn', 'Low stock: ' + it.name + ' — ' + one(it.qty) + ' ' + it.unit + ' left (alert level ' + one(it.lowAt) + ').']); });
  if (c.feedDaysLeft != null && c.feedDaysLeft <= 5) out.push(['urgent', 'Feed runs out in about ' + c.feedDaysLeft + ' day' + (c.feedDaysLeft === 1 ? '' : 's') + ' at the current rate.']);
  if (tier === 'full') {
    if (c.overdueReceivable > 0) out.push(['warn', 'Overdue customer balances: ' + kes(c.overdueReceivable) + '.']);
    if (kind === 'daily' && c.bigExpenses.length && c.bigExpenses[0].amount >= 20000) out.push(['info', 'Large expense today: ' + c.bigExpenses[0].category + ' · ' + kes(c.bigExpenses[0].amount) + '.']);
  }
  if (c.dutiesOverdue.length) out.push(['warn', c.dutiesOverdue.length + ' task' + (c.dutiesOverdue.length === 1 ? ' is' : 's are') + ' overdue' + (tier === 'general' ? '.' : ': ' + c.dutiesOverdue.slice(0, 3).map(function (d) { return d.title; }).join(', ') + '.')]);
  if (kind === 'daily' && c.eggs == null && c.hasFlock) out.push(['warn', 'No egg collection was recorded today.']);
  if (kind === 'daily' && c.feedKg == null && c.hasFlock) out.push(['info', 'No feed use was recorded today.']);
  c.upcomingHealth.slice(0, kind === 'daily' ? 3 : 6).forEach(function (r) { out.push(['info', 'Coming up: ' + (r.title || r.type) + ' on ' + niceDate(r.nextDueDate) + '.']); });
  return out;
}

// ---------------------------------------------------------------- report models
// A model is what every layout (email, text, PDF) renders:
// { kind, tier, title, period, generated, intro, kpis[], sections[], alerts[], summary[] }
// section: { title, rows?:[[label, value, note?]], table?:{head, rows}, bars?:[[label, value, display]] , note? }
function dailyModel(c, opts) {
  opts = opts || {};
  const on = opts.sections || sectionsOn('daily');
  const alerts = alertsFor(c, 'daily', 'full');
  const urgent = alerts.filter(function (a) { return a[0] === 'urgent'; }).length;
  const status = urgent ? 'Needs attention today' : (alerts.some(function (a) { return a[0] === 'warn'; }) ? 'Running, with items to follow up' : 'Normal');
  const m = { kind: 'daily', tier: 'full', title: 'Daily Farm Report', period: dayPeriod(c.s), generated: opts.generated, status, sample: !!opts.sample, kpis: [], sections: [], alerts, summary: [] };
  m.kpis = [
    { label: 'Eggs collected', value: orNot(c.eggs, num), sub: c.eggs != null ? num(c.trays) + ' trays' : 'No collection logged' },
    { label: 'Milk', value: orNot(c.milk, function (v) { return one(v) + ' L'; }), sub: c.milk != null ? 'Dairy production' : '' },
    { label: 'Sales recorded', value: kes(c.salesTotal), sub: c.salesCount + ' sale' + (c.salesCount === 1 ? '' : 's') + ' · ' + kes(c.incomePaid) + ' received' },
    { label: 'Net operating result', value: signedKes(c.net), sub: 'Recorded income − recorded expenses', tone: c.net < 0 ? 'bad' : 'good' },
  ];
  if (on.overview) {
    const act = [];
    if (c.eggs != null) act.push(num(c.eggs) + ' eggs collected');
    if (c.milk != null) act.push(one(c.milk) + ' L of milk');
    if (c.salesCount) act.push(c.salesCount + ' sale' + (c.salesCount === 1 ? '' : 's') + ' worth ' + kes(c.salesTotal));
    if (c.health) act.push(c.health + ' health record' + (c.health === 1 ? '' : 's'));
    if (c.dutiesDone) act.push(c.dutiesDone + ' task' + (c.dutiesDone === 1 ? '' : 's') + ' completed');
    m.sections.push({ key: 'overview', title: 'Daily farm overview', rows: [
      ['Date', niceDate(c.s, true)], ['Operational status', status],
      ['Activity', act.length ? act.join(' · ') : 'No farm activity was recorded today'],
      ['Important alerts', alerts.length ? alerts.length + ' (see Alerts below)' : 'None'],
      ['Outstanding issues', (c.dutiesOverdue.length ? c.dutiesOverdue.length + ' overdue task(s)' : 'No overdue tasks') + (c.lowItems.length ? ' · ' + c.lowItems.length + ' low-stock item(s)' : '')],
    ] });
  }
  if (on.livestock) {
    const rows = [
      ['Poultry on the farm', orNot(c.birds, num)],
      ['Birds added / sold / other', num(c.added) + ' / ' + num(c.sold) + ' / ' + num(c.otherOut)],
      ['Poultry deaths', c.died ? num(c.died) : NONE],
      ['Eggs collected', orNot(c.eggs, function (v) { return num(v) + ' (' + num(c.trays) + ' trays)'; })],
      ['Eggs broken / lost', c.eggLoss ? num(c.eggLoss) : NONE],
      ['Laying rate', c.eggs != null && c.birds ? one(c.eggs / c.birds * 100) + '% of birds on the farm' : NOT],
      ['Milk produced', orNot(c.milk, function (v) { return one(v) + ' litres'; })],
      ['Births', c.births.length ? c.births.map(function (b) { return sp(b.species) + ' ' + b.count; }).join(', ') : NONE],
      ['Breeding services (AI / bull)', c.services ? num(c.services) : NONE],
      ['Other livestock deaths', c.otherDeaths.length ? c.otherDeaths.map(function (d) { return sp(d.species) + ' ' + d.count; }).join(', ') : NONE],
      ['Health incidents', c.incidents.length ? c.incidents.map(function (r) { return r.title || r.condition || 'Illness'; }).join(', ') : NONE],
      ['Vaccinations / deworming', c.vaccinations.length ? c.vaccinations.map(function (r) { return r.title || r.type; }).join(', ') : NONE],
      ['Treatments / vet visits', c.treatments.length ? c.treatments.map(function (r) { return r.title || r.type; }).join(', ') : NONE],
    ];
    m.sections.push({ key: 'livestock', title: 'Livestock operations', rows });
  }
  if (on.feed) {
    m.sections.push({ key: 'feed', title: 'Feed & inventory', rows: [
      ['Feed used', orNot(c.feedKg, function (v) { return one(v) + ' kg'; })],
      ['Feed bought (restocks)', c.restocks ? one(c.feedBoughtKg) + ' kg in ' + c.restocks + ' restock(s)' : NONE],
      ['Feed in store', orNot(c.feedOnHand, function (v) { return one(v) + ' kg' + (c.feedDaysLeft != null ? ' · about ' + c.feedDaysLeft + ' days left' : ''); })],
      ['Low-stock items', c.lowItems.length ? c.lowItems.map(function (it) { return it.name + ' (' + one(it.qty) + ' ' + it.unit + ')'; }).join(', ') : 'None'],
    ] });
  }
  if (on.sales) {
    const rows = [['Total sales recorded', kes(c.salesTotal) + ' · ' + c.salesCount + ' sale(s)'], ['Payments received today', kes(c.cashIn)], ['Sold on credit (not yet paid)', kes(c.incomeOwed)], ['New customers', c.newCustomers ? num(c.newCustomers) : NONE], ['Unpaid customer balances (all dates)', kes(c.receivableTotal) + (c.overdueReceivable ? ' · ' + kes(c.overdueReceivable) + ' overdue' : '')]];
    m.sections.push({ key: 'sales', title: 'Sales & customers', rows, table: c.salesByProduct.length ? { head: ['Product', 'Amount'], rows: c.salesByProduct.map(function (r) { return [r[0], kes(r[1])]; }) } : null });
  }
  if (on.finance) {
    m.sections.push({ key: 'finance', title: 'Finance', note: 'Accounting period: ' + niceDate(c.s, true) + ' (records dated this day). Net operating result is recorded income minus recorded expenses — it is not profit after all costs and not a cash balance.', rows: [
      ['Total income', kes(c.income) + ' · ' + kes(c.incomePaid) + ' paid · ' + kes(c.incomeOwed) + ' unpaid'],
      ['Total expenses', kes(c.expense) + ' · ' + kes(c.expensePaid) + ' paid · ' + kes(c.expenseOwed) + ' unpaid'],
      ['Net operating result', signedKes(c.net)],
      ['Cash in / cash out today', kes(c.cashIn) + ' / ' + kes(c.cashOut)],
      ['Owed to the farm (all dates)', kes(c.receivableTotal)],
      ['The farm owes (all dates)', kes(c.payableTotal)],
    ], table: c.bigExpenses.length ? { head: ['Main expenses today', 'Amount', 'Status'], rows: c.bigExpenses.map(function (r) { return [r.category, kes(r.amount), r.owed ? 'Not paid' : 'Paid']; }) } : null });
  }
  if (on.team) {
    const ab = c.attBy;
    m.sections.push({ key: 'team', title: 'Team & workforce', note: 'Salaries and personal staff details are never included in this report.', rows: [
      ['Attendance', c.attendanceRecorded ? ['present', 'late', 'half', 'absent', 'leave', 'off'].filter(function (k) { return ab[k]; }).map(function (k) { return ab[k] + ' ' + ({ present: 'present', late: 'late', half: 'half day', absent: 'absent', leave: 'on leave', off: 'day off' })[k]; }).join(' · ') : NOT],
      ['Tasks completed', num(c.dutiesDone)], ['Tasks still open', num(c.dutiesOpen)],
      ['Overdue tasks', c.dutiesOverdue.length ? c.dutiesOverdue.slice(0, 6).map(function (d) { return d.title + ' (due ' + niceDate(d.dueDate) + ')'; }).join('; ') : 'None'],
    ] });
  }
  m.summary = managementSummary(c, alerts, 'daily', 'full');
  if (!on.alerts) m.alerts = [];
  return m;
}

function monthlyModel(c, prev, tier, opts) {
  opts = opts || {};
  const on = opts.sections || sectionsOn('monthly');
  const alerts = alertsFor(c, 'monthly', tier).filter(function (a) { return tier !== 'general' || a[0] !== 'info' || /Coming up/.test(a[1]); });
  const money = tier === 'full', sales = tier !== 'general';
  const m = { kind: 'monthly', tier, title: 'Monthly Farm Performance Report', period: opts.period, generated: opts.generated, sample: !!opts.sample, kpis: [], sections: [], alerts, summary: [] };
  const vs = function (cur, before, f) { if (cur == null || before == null || !before) return ''; const d = (cur - before) / before * 100; return (d >= 0 ? '▲ ' : '▼ ') + one(Math.abs(d)) + '% vs last month'; };
  m.kpis.push({ label: 'Eggs collected', value: orNot(c.eggs, num), sub: c.eggs != null ? (vs(c.eggs, prev && prev.eggs) || num(c.trays) + ' trays') : '' });
  m.kpis.push({ label: 'Milk produced', value: orNot(c.milk, function (v) { return one(v) + ' L'; }), sub: c.milk != null ? vs(c.milk, prev && prev.milk) : '' });
  m.kpis.push({ label: 'Poultry on the farm', value: orNot(c.birds, num), sub: c.birds != null && c.birdsStart != null ? 'Started the month at ' + num(c.birdsStart) : '' });
  if (money) m.kpis.push({ label: 'Net operating result', value: signedKes(c.net), sub: kes(c.income) + ' income · ' + kes(c.expense) + ' expenses', tone: c.net < 0 ? 'bad' : 'good' });
  else if (sales) m.kpis.push({ label: 'Sales recorded', value: kes(c.salesTotal), sub: vs(c.salesTotal, prev && prev.salesTotal) || c.salesCount + ' sales' });
  else m.kpis.push({ label: 'Tasks completed', value: num(c.dutiesDone), sub: 'By the whole team' });

  if (on.production) {
    const days = Object.keys(c.eggSeries).sort();
    m.sections.push({ key: 'production', title: 'Production achievements', rows: [
      ['Eggs collected', orNot(c.eggs, function (v) { return num(v) + ' (' + num(c.trays) + ' trays) · logged on ' + c.eggDays + ' of ' + c.spanDays + ' days'; })],
      ['Average per logged day', c.eggs != null && c.eggDays ? num(c.eggs / c.eggDays) + ' eggs' : NOT],
      ['Eggs broken / lost', c.eggLoss ? num(c.eggLoss) : NONE],
      ['Milk produced', orNot(c.milk, function (v) { return one(v) + ' L · logged on ' + c.milkDays + ' days'; })],
    ], columns: days.length ? days.map(function (d) { return [String(Number(d.slice(8))), c.eggSeries[d]]; }) : null, columnsTitle: 'Eggs collected per day (only days with a record)' });
  }
  if (on.livestock) {
    m.sections.push({ key: 'livestock', title: 'Livestock performance', rows: [
      ['Poultry: start → end of month', c.birds != null ? num(c.birdsStart) + ' → ' + num(c.birds) : NOT],
      ['Birds added / sold / died', num(c.added) + ' / ' + num(c.sold) + ' / ' + num(c.died)],
      ['Mortality', c.birdsStart ? one(c.died / c.birdsStart * 100) + '% of the starting flock' : NOT],
      ['Other livestock', c.livestockCounts.length ? c.livestockCounts.map(function (r) { return sp(r[0]) + ' ' + num(r[1]); }).join(' · ') : NOT],
      ['Births', c.births.length ? c.births.map(function (b) { return sp(b.species) + ' ' + b.count; }).join(', ') : NONE],
      ['Breeding services', c.services ? num(c.services) : NONE],
      ['Vaccinations / treatments / illnesses', c.vaccinations.length + ' / ' + c.treatments.length + ' / ' + c.incidents.length],
    ] });
  }
  if (on.sales && sales) {
    const rows = [['Sales recorded', kes(c.salesTotal) + ' · ' + c.salesCount + ' sale(s)' + (prev ? ' · ' + (vs(c.salesTotal, prev.salesTotal) || 'no sales last month to compare') : '')], ['Customers who bought', c.customersActive ? num(c.customersActive) : NONE], ['New customers', c.newCustomers ? num(c.newCustomers) : NONE]];
    if (money) rows.push(['Unpaid customer balances (end of month)', kes(c.receivableTotal) + (c.overdueReceivable ? ' · ' + kes(c.overdueReceivable) + ' overdue' : '')]);
    m.sections.push({ key: 'sales', title: 'Sales & customers', rows, bars: c.salesBySector.length ? c.salesBySector.map(function (r) { return [r[0], r[1], kes(r[1])]; }) : null, barsTitle: 'Sales by sector', table: money && c.receivableTop.length ? { head: ['Customer', 'Still owes'], rows: c.receivableTop.map(function (r) { return [r[0], kes(r[1])]; }) } : null });
  }
  if (on.feed) {
    m.sections.push({ key: 'feed', title: 'Feed & inventory', rows: [
      ['Feed used', orNot(c.feedKg, function (v) { return one(v) + ' kg'; })], ['Feed bought', c.restocks ? one(c.feedBoughtKg) + ' kg (' + c.restocks + ' restock(s))' : NONE],
      ['Feed in store now', orNot(c.feedOnHand, function (v) { return one(v) + ' kg'; })],
      ['Feed per egg', c.feedKg != null && c.eggs ? one(c.feedKg * 1000 / c.eggs) + ' g' : NOT],
      ['Low-stock items', c.lowItems.length ? c.lowItems.map(function (it) { return it.name; }).join(', ') : 'None'],
    ] });
  }
  if (on.finance && money) {
    m.sections.push({ key: 'finance', title: 'Finance, major expenses & operating costs', note: 'Accounting period: ' + niceDate(c.s) + ' – ' + niceDate(c.e) + '. Net operating result = recorded income − recorded expenses (not profit after all costs, not a cash balance). Salaries are not itemised.', rows: [
      ['Total income', kes(c.income) + ' · ' + kes(c.incomePaid) + ' received · ' + kes(c.incomeOwed) + ' unpaid'],
      ['Total expenses', kes(c.expense) + ' · ' + kes(c.expensePaid) + ' paid · ' + kes(c.expenseOwed) + ' unpaid'],
      ['Net operating result', signedKes(c.net) + (prev ? ' (last month ' + signedKes(prev.net) + ')' : '')],
      ['Cash in / cash out', kes(c.cashIn) + ' / ' + kes(c.cashOut)],
      ['The farm owes (end of month)', kes(c.payableTotal)],
    ], bars: c.expenseByCat.length ? c.expenseByCat.slice(0, 8).map(function (r) { return [r[0], r[1], kes(r[1])]; }) : null, barsTitle: 'Expenses by category',
    table: c.incomeByCat.length ? { head: ['Income by category', 'Amount'], rows: c.incomeByCat.map(function (r) { return [r[0], kes(r[1])]; }) } : null });
  }
  if (on.activities) {
    m.sections.push({ key: 'activities', title: 'Completed projects & activities', rows: [['Tasks completed', num(c.dutiesDone)], ['Farm events', c.events.length ? c.events.map(function (v) { return v.title + ' (' + niceDate(v.date) + ')'; }).join('; ') : NONE], ['Health work done', (c.vaccinations.length + c.treatments.length) ? (c.vaccinations.length + c.treatments.length) + ' vaccinations, dewormings and treatments' : NONE]] });
  }
  if (on.team) {
    const ab = c.attBy, marked = Object.keys(ab).reduce(function (a, k) { return a + ab[k]; }, 0), present = (ab.present || 0) + (ab.late || 0) + (ab.half || 0);
    m.sections.push({ key: 'team', title: 'Workforce achievements', note: 'Team totals only — no individual salaries or personal records.', rows: [
      ['Attendance', c.attendanceRecorded ? one(present / Math.max(1, marked - (ab.off || 0) - (ab.leave || 0)) * 100) + '% of working days attended (' + num(marked) + ' days marked)' : NOT],
      ['Tasks completed by the team', num(c.dutiesDone)], ['Tasks still open', num(c.dutiesOpen)],
    ] });
  }
  if (on.challenges) {
    const ch = alerts.filter(function (a) { return a[0] !== 'info'; }).map(function (a) { return [a[0] === 'urgent' ? 'Urgent' : 'Follow up', a[1]]; });
    m.sections.push({ key: 'challenges', title: 'Major challenges', rows: ch.length ? ch : [['—', 'No major challenges were recorded this month.']] });
  }
  if (on.plans) {
    const pl = c.nextEvents.map(function (v) { return [niceDate(v.date), v.title]; }).concat(c.upcomingHealth.map(function (r) { return [niceDate(r.nextDueDate), (r.title || r.type) + ' (health)']; }));
    m.sections.push({ key: 'plans', title: 'Important plans for next month', rows: pl.length ? pl.slice(0, 10) : [['—', 'Nothing scheduled yet in the farm calendar.']] });
  }
  m.summary = managementSummary(c, alerts, 'monthly', tier, prev);
  return m;
}

function managementSummary(c, alerts, kind, tier, prev) {
  const s = [];
  const urgent = alerts.filter(function (a) { return a[0] === 'urgent'; });
  if (urgent.length) s.push('Needs your attention first: ' + urgent.map(function (a) { return a[1]; }).join(' '));
  if (c.eggs != null) s.push((kind === 'daily' ? 'Today ' : 'This month ') + num(c.eggs) + ' eggs were collected' + (prev && prev.eggs ? ' (' + (c.eggs >= prev.eggs ? 'up' : 'down') + ' from ' + num(prev.eggs) + ' last month)' : '') + '.');
  else if (c.hasFlock) s.push('Egg collection was not recorded' + (kind === 'daily' ? ' today' : '') + ' — figures for production are incomplete.');
  if (tier === 'full') {
    s.push('Recorded income ' + kes(c.income) + ' against expenses ' + kes(c.expense) + ', a net operating result of ' + signedKes(c.net) + '.');
    if (c.incomeOwed > 0) s.push(kes(c.incomeOwed) + ' of ' + (kind === 'daily' ? "today's" : "this month's") + ' sales has not been paid yet; customers owe ' + kes(c.receivableTotal) + ' in total.');
  } else if (tier === 'manager' && c.salesTotal) s.push('Sales recorded: ' + kes(c.salesTotal) + '.');
  const warn = alerts.filter(function (a) { return a[0] === 'warn'; });
  if (warn.length) s.push(warn.length + ' item' + (warn.length === 1 ? '' : 's') + ' to follow up (see alerts).');
  if (!urgent.length && !warn.length) s.push('No urgent issues were recorded.');
  return s;
}

// A layout test with made-up figures, clearly marked. Used by "Send a test
// email" so no real farm or staff data leaves in a test.
function sampleCollect(s, e) {
  const st = { settings: { traySize: 30 }, eggs: [{ id: 'x1', date: s, total: 240 }], flock: [{ id: 'b', count: 300, dateAdded: '2000-01-01', removals: [{ date: s, count: 1, reason: 'died' }] }],
    incomes: [{ id: 'i', date: s, category: 'Egg Sales', amount: 9600 }, { id: 'i2', date: s, category: 'Milk Sales', amount: 2500, paymentStatus: 'owed', payments: [] }],
    expenses: [{ id: 'x', date: s, category: 'Feed', amount: 4200 }], feedLogs: [{ id: 'f', date: s, quantityKg: 32 }], feedStock: { onHandKg: 180, lowStockKg: 50, restocks: [{ date: '2000-01-01', quantityKg: 500 }] },
    livestock: { cattle: { journal: [{ date: s, quantity: 42 }] } } };
  return collect(st, { attendance: [{ uid: 'a', date: s, status: 'present' }, { uid: 'b', date: s, status: 'present' }], duties: [] }, s, e);
}

// ---------------------------------------------------------------- email layout
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); }
const TIER_LABEL = { full: 'Owner & administrators edition', manager: 'Managers edition', general: 'Team edition' };
function barsHtml(title, bars) {
  const max = Math.max.apply(null, bars.map(function (b) { return n(b[1]); }).concat([1]));
  return '<div style="margin:14px 0 4px;font-size:12px;font-weight:700;color:' + C.grey + '">' + esc(title) + '</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">' + bars.slice(0, 31).map(function (b) {
      const w = Math.max(2, Math.round(n(b[1]) / max * 100));
      return '<tr><td style="width:30%;padding:2px 8px 2px 0;font-size:11px;color:' + C.ink + ';white-space:nowrap">' + esc(b[0]) + '</td>' +
        '<td style="padding:2px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td width="' + w + '%" style="background:' + C.emerald + ';height:10px;border-radius:3px;font-size:0;line-height:0">&nbsp;</td><td style="font-size:0">&nbsp;</td></tr></table></td>' +
        '<td style="width:22%;padding:2px 0 2px 8px;font-size:11px;text-align:right;white-space:nowrap">' + esc(b[2]) + '</td></tr>';
    }).join('') + '</table>';
}
function columnsHtml(title, cols) {
  const max = Math.max.apply(null, cols.map(function (b) { return n(b[1]); }).concat([1]));
  return '<div style="margin:14px 0 4px;font-size:12px;font-weight:700;color:' + C.grey + '">' + esc(title) + ' · highest ' + num(max) + '</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed"><tr>' + cols.map(function (b) {
      const h = Math.max(2, Math.round(n(b[1]) / max * 70));
      return '<td style="vertical-align:bottom;padding:0 1px;height:72px"><div title="' + esc(b[0] + ': ' + num(b[1])) + '" style="height:' + h + 'px;background:' + C.emerald + ';border-radius:2px 2px 0 0;font-size:0;line-height:0">&nbsp;</div></td>';
    }).join('') + '</tr><tr>' + cols.map(function (b, i) { return '<td style="font-size:9px;color:' + C.grey + ';text-align:center;padding-top:2px">' + (i % 5 === 0 || i === cols.length - 1 ? esc(b[0]) : '') + '</td>'; }).join('') + '</tr></table>';
}
function renderHtml(m, brand) {
  brand = brand || {};
  const alertColor = { urgent: C.red, warn: C.amber, info: C.green };
  const kpi = m.kpis.map(function (k) {
    return '<td class="kpi" width="50%" style="padding:6px;vertical-align:top"><div style="background:' + (k.tone === 'bad' ? '#FEF3F2' : '#F2FBF6') + ';border:1px solid ' + C.line + ';border-top:3px solid ' + (k.tone === 'bad' ? C.red : C.gold) + ';border-radius:12px;padding:12px 14px">' +
      '<div style="font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:' + C.grey + ';font-weight:700">' + esc(k.label) + '</div>' +
      '<div style="font-size:21px;font-weight:800;color:' + (k.value === NOT ? C.grey : (k.tone === 'bad' ? C.red : C.forest)) + ';margin-top:4px">' + esc(k.value) + '</div>' +
      (k.sub ? '<div style="font-size:11.5px;color:' + C.grey + ';margin-top:2px">' + esc(k.sub) + '</div>' : '') + '</div></td>';
  });
  const kpiRows = []; for (let i = 0; i < kpi.length; i += 2) kpiRows.push('<tr>' + kpi[i] + (kpi[i + 1] || '<td></td>') + '</tr>');
  const alerts = m.alerts.length ? '<tr><td style="padding:6px 24px 4px"><div style="font-size:13px;font-weight:800;color:' + C.forest + ';margin:6px 0">Alerts &amp; recommendations</div>' +
    m.alerts.map(function (a) { return '<div style="border-left:4px solid ' + alertColor[a[0]] + ';background:' + (a[0] === 'urgent' ? '#FEF3F2' : a[0] === 'warn' ? '#FFFAEB' : '#F2FBF6') + ';padding:8px 12px;margin:0 0 6px;border-radius:6px;font-size:13px;color:' + C.ink + '"><strong style="color:' + alertColor[a[0]] + '">' + ({ urgent: 'Urgent', warn: 'Follow up', info: 'Note' })[a[0]] + ':</strong> ' + esc(a[1]) + '</div>'; }).join('') + '</td></tr>' : '';
  const secs = m.sections.map(function (s) {
    let h = '<tr><td style="padding:14px 24px 2px"><div style="font-size:13px;font-weight:800;color:' + C.forest + ';padding-bottom:6px;border-bottom:2px solid ' + C.gold + '">' + esc(s.title) + '</div>';
    if (s.note) h += '<div style="font-size:11.5px;color:' + C.grey + ';margin:6px 0">' + esc(s.note) + '</div>';
    if (s.rows) h += '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">' + s.rows.map(function (r) {
      const muted = r[1] === NOT || r[1] === NONE;
      return '<tr><td style="padding:7px 10px 7px 0;border-bottom:1px solid ' + C.line + ';font-size:13px;color:' + C.grey + ';width:44%;vertical-align:top">' + esc(r[0]) + '</td><td style="padding:7px 0;border-bottom:1px solid ' + C.line + ';font-size:13px;font-weight:' + (muted ? 400 : 700) + ';color:' + (muted ? C.grey : C.ink) + ';vertical-align:top">' + esc(r[1]) + '</td></tr>';
    }).join('') + '</table>';
    if (s.bars) h += barsHtml(s.barsTitle || '', s.bars);
    if (s.columns) h += columnsHtml(s.columnsTitle || '', s.columns);
    if (s.table) h += '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:10px"><tr>' + s.table.head.map(function (x, i) { return '<th style="background:' + C.forest + ';color:#fff;font-size:11.5px;text-align:' + (i ? 'right' : 'left') + ';padding:7px 10px">' + esc(x) + '</th>'; }).join('') + '</tr>' +
      s.table.rows.map(function (r, j) { return '<tr>' + r.map(function (x, i) { return '<td style="padding:6px 10px;font-size:12.5px;text-align:' + (i ? 'right' : 'left') + ';background:' + (j % 2 ? '#FAFAF6' : '#fff') + ';border-bottom:1px solid ' + C.line + '">' + esc(x) + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>';
    return h + '</td></tr>';
  }).join('');
  const sample = m.sample ? '<tr><td style="background:#FFFAEB;color:' + C.amber + ';font-size:12px;font-weight:700;padding:8px 24px;text-align:center">SAMPLE DATA — this is a layout and delivery test. None of these figures are real farm records.</td></tr>' : '';
  return '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light">' +
    '<style>@media (max-width:520px){ td.kpi{ display:block!important; width:100%!important; } }</style></head>' +
    '<body style="margin:0;background:' + C.cream + ';font-family:Arial,Helvetica,sans-serif">' +
    '<span style="display:none;max-height:0;overflow:hidden">' + esc(m.title + ' · ' + m.period.label + ' · ' + (m.summary[0] || '')) + '</span>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:' + C.cream + ';padding:18px 8px"><tr><td align="center">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#fff;border-radius:16px;overflow:hidden;border:1px solid ' + C.line + '">' +
    '<tr><td style="background:' + C.forest + ';background-image:linear-gradient(120deg,' + C.forest + ',' + C.green + ');padding:18px 24px;color:#fff">' +
    '<table role="presentation" width="100%"><tr><td style="vertical-align:middle"><img src="' + esc(brand.logoUrl || '') + '" width="64" alt="' + esc(brand.name || 'Kenokip Farm') + '" style="display:block;border:0;width:64px;height:auto"></td>' +
    '<td style="vertical-align:middle;padding-left:14px"><div style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:' + C.gold + ';font-weight:700">' + esc(brand.name || 'Kenokip Farm') + (m.tier && m.kind === 'monthly' ? ' · ' + esc(TIER_LABEL[m.tier]) : '') + '</div>' +
    '<div style="font-size:22px;font-weight:800;margin-top:2px">' + esc(m.title) + '</div>' +
    '<div style="font-size:13px;color:#D8EFE4;margin-top:2px">Reporting period: ' + esc(m.period.kind === 'daily' ? m.period.label : m.period.label + ' (' + niceDate(m.period.start) + ' – ' + niceDate(m.period.end) + ')') + '</div></td></tr></table></td></tr>' +
    sample +
    '<tr><td style="padding:14px 24px 4px;font-size:12px;color:' + C.grey + '">Generated ' + esc(m.generated || '') + ' (East Africa Time)' + (m.status ? ' · Status: <strong style="color:' + C.forest + '">' + esc(m.status) + '</strong>' : '') + '</td></tr>' +
    '<tr><td style="padding:6px 24px 2px"><div style="background:' + C.cream + ';border-radius:12px;padding:12px 14px;font-size:13.5px;line-height:1.5;color:' + C.ink + '"><strong style="color:' + C.forest + '">Summary.</strong> ' + esc(m.summary.join(' ')) + '</div></td></tr>' +
    '<tr><td style="padding:8px 18px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">' + kpiRows.join('') + '</table></td></tr>' +
    alerts + secs +
    '<tr><td style="padding:16px 24px 6px"><div style="font-size:13px;font-weight:800;color:' + C.forest + '">Management summary</div><ul style="margin:6px 0 0 18px;padding:0;font-size:13px;line-height:1.55;color:' + C.ink + '">' + m.summary.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></td></tr>' +
    (brand.appUrl ? '<tr><td style="padding:12px 24px"><a href="' + esc(brand.appUrl) + '" style="display:inline-block;background:' + C.gold + ';color:' + C.forest + ';font-weight:700;text-decoration:none;padding:10px 18px;border-radius:10px;font-size:14px">Open the farm app</a>' + (m.attached ? '<span style="font-size:12px;color:' + C.grey + ';padding-left:10px">Full report attached as PDF.</span>' : '') + '</td></tr>' : '') +
    '<tr><td style="padding:14px 24px 18px;border-top:1px solid ' + C.line + ';font-size:11.5px;line-height:1.5;color:' + C.grey + '">' + esc(brand.foot || 'Kenokip Farm · Marumbasi, Kericho County, Kenya') + '<br>' + esc(brand.contact || 'info@kenokipfarm.co.ke') + '<br>' +
    (m.kind === 'daily' ? 'Private report for the farm owner. Please do not forward.' : 'Confidential to the Kenokip Farm team. ' + esc(TIER_LABEL[m.tier] || '') + '.') + ' Figures come from the farm records in the app; “Not recorded” means nothing was entered.</td></tr>' +
    '</table></td></tr></table></body></html>';
}
function renderText(m) {
  const out = [m.title + ' — ' + m.period.label, 'Generated ' + (m.generated || '') + ' (EAT)', ''];
  if (m.sample) out.push('SAMPLE DATA — layout and delivery test, not real farm records.', '');
  out.push('SUMMARY', m.summary.join(' '), '');
  m.kpis.forEach(function (k) { out.push(k.label + ': ' + k.value + (k.sub ? ' (' + k.sub + ')' : '')); });
  if (m.alerts.length) { out.push('', 'ALERTS'); m.alerts.forEach(function (a) { out.push('- [' + a[0] + '] ' + a[1]); }); }
  m.sections.forEach(function (s) { out.push('', s.title.toUpperCase()); (s.rows || []).forEach(function (r) { out.push('  ' + r[0] + ': ' + r[1]); }); if (s.table) s.table.rows.forEach(function (r) { out.push('  ' + r.join(' — ')); }); });
  return out.join('\n');
}

// ---------------------------------------------------------------- PDF
function renderPdf(m, brand, logoBuffer) {
  const PDFDocument = require('pdfkit');
  return new Promise(function (resolve, reject) {
    const doc = new PDFDocument({ size: 'A4', bufferPages: true, margins: { top: 40, bottom: 48, left: 42, right: 42 }, info: { Title: m.title + ' — ' + m.period.label, Author: (brand && brand.name) || 'Kenokip Farm' } });
    const chunks = []; doc.on('data', function (b) { chunks.push(b); }); doc.on('end', function () { resolve(Buffer.concat(chunks)); }); doc.on('error', reject);
    const W = doc.page.width - 84, L = 42;
    const clean = function (t) { return String(t == null ? '' : t).replace(/[−–]/g, '-').replace(/▲ ?/g, 'up ').replace(/▼ ?/g, 'down ').replace(/→/g, 'to').replace(/[“”]/g, '"').replace(/[^\x20-\x7E\u00A0-\u00FF]/g, ''); };
    const need = function (h) { if (doc.y + h > doc.page.height - 60) doc.addPage(); };
    // Header band
    doc.rect(0, 0, doc.page.width, 96).fill(C.forest);
    if (logoBuffer) { try { doc.image(logoBuffer, L, 16, { height: 62 }); } catch (e) {} }
    doc.fillColor(C.gold).font('Helvetica-Bold').fontSize(9).text(clean(((brand && brand.name) || 'KENOKIP FARM').toUpperCase() + (m.kind === 'monthly' ? ' · ' + TIER_LABEL[m.tier] : '')), L + 86, 22, { width: W - 86 });
    doc.fillColor('#FFFFFF').fontSize(19).text(clean(m.title), L + 86, 36, { width: W - 86 });
    doc.fillColor('#D8EFE4').font('Helvetica').fontSize(10).text(clean('Reporting period: ' + (m.kind === 'daily' ? m.period.label : m.period.label + ' (' + niceDate(m.period.start) + ' - ' + niceDate(m.period.end) + ')')), L + 86, 62, { width: W - 86 });
    doc.y = 110;
    doc.fillColor(C.grey).fontSize(9).text(clean('Generated ' + (m.generated || '') + ' (East Africa Time)' + (m.status ? '   Status: ' + m.status : '')), L, doc.y, { width: W });
    if (m.sample) { doc.moveDown(0.4); doc.fillColor(C.amber).font('Helvetica-Bold').text('SAMPLE DATA - layout and delivery test. None of these figures are real farm records.', { width: W }); doc.font('Helvetica'); }
    doc.moveDown(0.6);
    // Summary box
    const sumText = clean(m.summary.join(' '));
    const sh = doc.heightOfString(sumText, { width: W - 20 }) + 18;
    doc.roundedRect(L, doc.y, W, sh, 8).fill(C.cream);
    doc.fillColor(C.ink).fontSize(10).text(sumText, L + 10, doc.y + 9, { width: W - 20 });
    doc.y += 12;
    // KPI cards
    const kw = (W - 12) / 2; let ky = doc.y;
    m.kpis.forEach(function (k, i) {
      const x = L + (i % 2) * (kw + 12); if (i % 2 === 0 && i) ky += 64;
      doc.roundedRect(x, ky, kw, 56, 8).fillAndStroke(k.tone === 'bad' ? '#FEF3F2' : '#F2FBF6', C.line);
      doc.rect(x, ky, kw, 3).fill(k.tone === 'bad' ? C.red : C.gold);
      doc.fillColor(C.grey).font('Helvetica-Bold').fontSize(7.5).text(clean(k.label.toUpperCase()), x + 10, ky + 9, { width: kw - 20 });
      doc.fillColor(k.tone === 'bad' ? C.red : C.forest).fontSize(15).text(clean(k.value), x + 10, ky + 20, { width: kw - 20 });
      doc.fillColor(C.grey).font('Helvetica').fontSize(8).text(clean(k.sub || ''), x + 10, ky + 40, { width: kw - 20, height: 12, ellipsis: true });
    });
    doc.y = ky + 70; doc.x = L;
    const heading = function (t) { need(40); doc.moveDown(0.4); doc.fillColor(C.forest).font('Helvetica-Bold').fontSize(12).text(clean(t), L, doc.y, { width: W }); doc.rect(L, doc.y + 2, W, 1.5).fill(C.gold); doc.y += 8; doc.font('Helvetica'); };
    if (m.alerts.length) {
      heading('Alerts & recommendations');
      m.alerts.forEach(function (a) {
        const t = clean(a[1]), h = doc.heightOfString(t, { width: W - 24 }) + 10; need(h + 4);
        const col = a[0] === 'urgent' ? C.red : a[0] === 'warn' ? C.amber : C.green;
        doc.rect(L, doc.y, 3, h).fill(col); doc.fillColor(C.ink).fontSize(9.5).text(t, L + 12, doc.y + 5, { width: W - 24 }); doc.y += 6;
      });
    }
    m.sections.forEach(function (s) {
      heading(s.title);
      if (s.note) { doc.fillColor(C.grey).fontSize(8.5).text(clean(s.note), L, doc.y, { width: W }); doc.moveDown(0.3); }
      (s.rows || []).forEach(function (r) {
        const v = clean(r[1]), h = Math.max(doc.heightOfString(v, { width: W * 0.56 }), doc.heightOfString(clean(r[0]), { width: W * 0.4 })) + 8; need(h);
        const y = doc.y;
        doc.fillColor(C.grey).font('Helvetica').fontSize(9.5).text(clean(r[0]), L, y + 4, { width: W * 0.4 });
        doc.fillColor(r[1] === NOT || r[1] === NONE ? C.grey : C.ink).font(r[1] === NOT || r[1] === NONE ? 'Helvetica' : 'Helvetica-Bold').text(v, L + W * 0.44, y + 4, { width: W * 0.56 });
        doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.5).strokeColor(C.line).stroke(); doc.y = y + h; doc.font('Helvetica');
      });
      if (s.bars) {
        need(30); doc.moveDown(0.5); doc.fillColor(C.grey).font('Helvetica-Bold').fontSize(9).text(clean(s.barsTitle || ''), L, doc.y); doc.font('Helvetica'); doc.moveDown(0.2);
        const max = Math.max.apply(null, s.bars.map(function (b) { return n(b[1]); }).concat([1]));
        s.bars.slice(0, 31).forEach(function (b) {
          need(13); const y = doc.y;
          doc.fillColor(C.ink).fontSize(8).text(clean(b[0]), L, y + 1, { width: 110, height: 10, ellipsis: true });
          doc.rect(L + 116, y + 2, Math.max(2, (W - 200) * n(b[1]) / max), 7).fill(C.emerald);
          doc.fillColor(C.ink).text(clean(b[2]), L + W - 80, y + 1, { width: 80, align: 'right' }); doc.y = y + 12;
        });
      }
      if (s.columns) {
        need(110); doc.moveDown(0.5);
        const max = Math.max.apply(null, s.columns.map(function (b) { return n(b[1]); }).concat([1]));
        doc.fillColor(C.grey).font('Helvetica-Bold').fontSize(9).text(clean((s.columnsTitle || '') + ' - highest ' + num(max)), L, doc.y); doc.font('Helvetica');
        const top = doc.y + 4, ch = 70, cw = W / s.columns.length;
        doc.moveTo(L, top + ch).lineTo(L + W, top + ch).lineWidth(0.5).strokeColor(C.line).stroke();
        s.columns.forEach(function (b, i) {
          const h = Math.max(1, ch * n(b[1]) / max);
          doc.rect(L + i * cw + 1, top + ch - h, Math.max(1, cw - 2), h).fill(C.emerald);
          if (i % 5 === 0 || i === s.columns.length - 1) doc.fillColor(C.grey).fontSize(7).text(clean(b[0]), L + i * cw - 4, top + ch + 3, { width: cw + 8, align: 'center' });
        });
        doc.y = top + ch + 16; doc.x = L;
      }
      if (s.table) {
        need(40); doc.moveDown(0.5); const cols = s.table.head.length, cw = W / cols;
        let y = doc.y; doc.rect(L, y, W, 16).fill(C.forest);
        s.table.head.forEach(function (h, i) { doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.5).text(clean(h), L + i * cw + 6, y + 4, { width: cw - 12, align: i ? 'right' : 'left' }); });
        y += 16; doc.font('Helvetica');
        s.table.rows.forEach(function (r, j) {
          if (y + 15 > doc.page.height - 60) { doc.addPage(); y = doc.y; }
          if (j % 2) doc.rect(L, y, W, 15).fill('#FAFAF6');
          r.forEach(function (x, i) { doc.fillColor(C.ink).fontSize(8.5).text(clean(x), L + i * cw + 6, y + 4, { width: cw - 12, align: i ? 'right' : 'left', height: 10, ellipsis: true }); });
          y += 15;
        });
        doc.y = y + 4;
      }
    });
    heading('Management summary');
    m.summary.forEach(function (x) { need(24); doc.fillColor(C.ink).fontSize(10).text('-  ' + clean(x), L, doc.y, { width: W }); doc.moveDown(0.2); });
    // Footer on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const bm = doc.page.margins.bottom; doc.page.margins.bottom = 0;
      doc.fillColor(C.grey).fontSize(7.5).text(clean(((brand && brand.name) || 'Kenokip Farm') + ' · ' + ((brand && brand.contact) || 'info@kenokipfarm.co.ke') + '   ·   ' + (m.kind === 'daily' ? 'Private - owner only' : 'Confidential - ' + TIER_LABEL[m.tier]) + '   ·   Page ' + (i - range.start + 1) + ' of ' + range.count), L, doc.page.height - 34, { width: W, align: 'center', lineBreak: false });
      doc.page.margins.bottom = bm;
    }
    doc.end();
  });
}

module.exports = {
  TZ, NOT, NONE, SECTIONS, DEFAULTS, TIERS, TIER_LABEL,
  nairobiISO, nairobiHM, nairobiDow, addDaysISO, hmToMin, dayPeriod, previousMonthPeriod, monthPeriod, previousWeekPeriod, niceDate,
  withDefaults, cleanEmail, maxTierFor, tierFor, exclusionReason, monthlyRecipients,
  collect, sampleCollect, alertsFor, dailyModel, monthlyModel, renderHtml, renderText, renderPdf, kes,
};
