// Unit tests for the merge used when saving (see "Safe saving" in app.js).
// The merge functions are read straight out of app.js, so this always tests
// the real code.
const fs = require('fs'), path = require('path');
(function extract(){
  const s = fs.readFileSync(path.join(__dirname,'../../app.js'),'utf8');
  const a = s.indexOf('  var syncBase = null'), b = s.indexOf('  function syncSaveLocalMeta');
  fs.writeFileSync(path.join(__dirname,'merge-extract.js'), s.slice(a,b)+'\nmodule.exports={syncMerge3:syncMerge3, syncEq:syncEq};\n');
})();
const {syncMerge3:M, syncEq} = require('./merge-extract');
const clone = x => JSON.parse(JSON.stringify(x));
let fails = 0;
function t(name, cond){ console.log((cond?'PASS ':'FAIL ')+name); if(!cond) fails++; }
const base = { eggs:[{id:'e1',date:'d1',total:10}], expenses:[{id:'x1',amount:100,note:''}], healthRecords:[{id:'h1',title:'NCD'}],
  feedStock:{onHandKg:100, lowStockKg:20, restocks:[]}, settings:{expenseCategories:['Feed','Other'], traySize:30, about:{bio:'a'}}, trash:[] };
// 1 both add
let l = clone(base); l.eggs.push({id:'e2',date:'d2',total:5});
let s = clone(base); s.expenses.push({id:'x2',amount:50});
let m = M(base,l,s);
t('offline phone adds eggs, laptop adds expense → both kept', m.eggs.length===2 && m.expenses.length===2);
// 2 delete vs edit other
l = clone(base); l.expenses = [];
s = clone(base); s.eggs[0].total = 12;
m = M(base,l,s);
t('delete here + edit elsewhere → both applied', m.expenses.length===0 && m.eggs[0].total===12);
// 3 same record different fields
l = clone(base); l.expenses[0].note='diesel';
s = clone(base); s.expenses[0].amount=120;
m = M(base,l,s);
t('same record, different fields → field-level merge', m.expenses[0].note==='diesel' && m.expenses[0].amount===120);
// 4 counter
l = clone(base); l.feedStock.onHandKg = 80;
s = clone(base); s.feedStock.onHandKg = 150;
m = M(base,l,s);
t('feed stock: used 20 here, restocked 50 elsewhere → 130', m.feedStock.onHandKg===130);
// 5 category lists
l = clone(base); l.settings.expenseCategories.push('Labour');
s = clone(base); s.settings.expenseCategories.push('Fuel'); s.settings.expenseCategories = s.settings.expenseCategories.filter(c=>c!=='Other');
m = M(base,l,s);
t('category lists: union of adds, removal kept', syncEq(m.settings.expenseCategories,['Feed','Fuel','Labour']));
// 6 employee case: only eggs changed here; vet changed health elsewhere
l = clone(base); l.eggs[0].total = 11;
s = clone(base); s.healthRecords.push({id:'h2',title:'Deworm'});
m = M(base,l,s);
t('farmhand edit does not overwrite vet edit (untouched sections come from cloud)', m.healthRecords.length===2 && m.eggs[0].total===11 && syncEq(m.healthRecords, s.healthRecords));
// 7 deleted elsewhere, untouched here → stays deleted
l = clone(base); l.eggs.push({id:'e3',total:1});
s = clone(base); s.healthRecords = [];
m = M(base,l,s);
t('deleted elsewhere stays deleted', m.healthRecords.length===0 && m.eggs.length===2);
// 8 conflict on same field → this device wins
l = clone(base); l.settings.about.bio='mine';
s = clone(base); s.settings.about.bio='theirs';
t('same field edited in both → latest save wins', M(base,l,s).settings.about.bio==='mine');
// 9 nothing changed here → exactly cloud
l = clone(base); s = clone(base); s.eggs.push({id:'e9',total:3});
t('no local change → cloud copy unchanged', syncEq(M(base,l,s), s));
// 10 nested records: flock removals
const b2 = {flock:[{id:'b1',count:10,removals:[]}]};
l = clone(b2); l.flock[0].removals.push({id:'r1',count:1});
s = clone(b2); s.flock[0].removals.push({id:'r2',count:2});
t('nested lists (flock sales/losses) merge by id', M(b2,l,s).flock[0].removals.length===2);
console.log(fails ? fails+' FAILED' : 'all merge tests passed');
process.exit(fails?1:0);
