// Server-side change log (functions/audit.js): compares before/after of a
// document and writes one auditLog entry naming who changed what, with a
// copy of removed records. Runs the real code against a fake database.
//   node unit/audit.test.js      (needs ../functions/node_modules)
const path = require('path');
const makeAudit = require(path.join(__dirname, '..', '..', 'functions', 'audit.js'));
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }
const written = [];
const users = { u1: { email: 'hand@example.test', name: 'Farm Hand', role: 'employee', jobTitle: 'farmhand' } };
const db = { collection(c){
  if (c === 'auditLog') return { add(e){ written.push(e); return Promise.resolve(); } };
  return { doc(id){ return { get(){ return Promise.resolve({ exists: !!users[id], data(){ return users[id]; } }); } }; } };
} };
const a = makeAudit({}, db);
function snap(d){ return { exists: !!d, data(){ return d; } }; }
function ev(before, after, extra){ return Object.assign({ authType: 'app_user', authId: 'u1', document: 'farms/kenokip', params: { farmId: 'kenokip' }, data: { before: snap(before), after: snap(after) } }, extra || {}); }
(async function(){
  const eggs = []; for (let i = 0; i < 40; i++) eggs.push({ id: 'e' + i, count: i });
  const base = { version: 3, eggs, settings: { eggPrice: 15 }, livestock: { cattle: { herd: [{ id: 'c1', tag: 'A' }] } } };

  // 1. Version bump only: nothing written.
  let r = await a.record(ev(base, Object.assign({}, base, { version: 4 })), 'record-change', '');
  check('a save that changes nothing is not logged', r === null && written.length === 0);

  // 2. One added, one changed, one removed.
  const after = JSON.parse(JSON.stringify(base));
  after.eggs.push({ id: 'new', count: 1 }); after.eggs[0].count = 99; after.eggs.splice(5, 1);
  r = await a.record(ev(base, after), 'record-change', '');
  check('entry is written', written.length === 1);
  check('entry says who (name, role, job) from the users record', r.uid === 'u1' && r.name === 'Farm Hand' && r.jobTitle === 'farmhand');
  check('entry is marked as from the server', r.source === 'server' && r.authType === 'app_user');
  check('detail counts added, changed and removed', /eggs \+1, 1 changed, −1/.test(r.detail));
  check('removed record is copied', r.removed && r.removed.length === 1 && r.removed[0].record.id === 'e5');
  check('changed record keeps its old version', r.changedBefore && r.changedBefore[0].before.count === 0);

  // 3. Mass delete: copies capped, flagged.
  r = await a.record(ev(base, Object.assign({}, base, { eggs: [] })), 'record-change', '');
  check('mass delete is reported with the count', /eggs −40/.test(r.detail));
  check('copies are capped and the cap is flagged', r.removed.length === 25 && r.moreNotCopied === true);

  // 4. Nested lists and settings fields.
  const n = JSON.parse(JSON.stringify(base));
  n.livestock.cattle.herd = []; n.settings.eggPrice = 20;
  r = await a.record(ev(base, n), 'record-change', '');
  check('nested list (livestock.cattle.herd) is followed', /livestock\.cattle\.herd −1/.test(r.detail));
  check('changed setting is named', /settings\.eggPrice/.test(r.detail));

  // 5. Per-record collections: delete keeps a copy; create is noted.
  r = await a.record(ev({ amount: 500, note: 'x' }, null, { document: 'incomes/i1', params: { id: 'i1' } }), 'money-change', 'income i1');
  check('deleted income is logged with a copy', r.detail === 'deleted income i1' && r.removed[0].record.amount === 500);
  r = await a.record(ev(null, { amount: 1 }, { document: 'expenses/x1' }), 'money-change', 'expense x1');
  check('created expense is logged', r.detail === 'created expense x1');

  // 6. Server-made changes are labelled, not blamed on a person.
  r = await a.record(ev(base, after, { authType: 'service_account', authId: 'svc' }), 'record-change', '');
  check('server changes are labelled Server with no uid', r.uid === null && r.name === 'Server');

  check('every entry fits the 300-character detail limit', written.every(function(e){ return e.detail.length <= 300; }));
  console.log(failed ? failed + ' FAILED' : 'All audit checks passed');
  process.exit(failed ? 1 : 0);
})();
