// Backups must never miss data silently. Top-level collections are found
// automatically at backup time; sub-collections are not, so every
// sub-collection the code or the rules use must be listed in BACKUP_SUBS
// (functions/farmsettings.js) or in BACKUP_SKIP with a reason.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }
const fsSrc = fs.readFileSync(path.join(root, 'functions', 'farmsettings.js'), 'utf8');
const subsDecl = fsSrc.match(/const BACKUP_SUBS = (\{[^;]*\});/)[1];
const SUBS = eval('(' + subsDecl + ')');
const covered = new Set([].concat.apply([], Object.keys(SUBS).map(k => SUBS[k])));
const files = ['app.js'].concat(fs.readdirSync(path.join(root, 'functions')).filter(f => f.endsWith('.js')).map(f => 'functions/' + f));
const found = new Set();
files.forEach(f => {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  for (const m of src.matchAll(/\.(?:doc\([^)]*\)|ref)\.collection\(\s*'([A-Za-z0-9_]+)'/g)) found.add(m[1]);
});
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8').split('\n');
let depth = 0, inDocs = false;
const nested = new Set();
rules.forEach(line => {
  const m = line.match(/^\s*match \/([A-Za-z0-9_]+)\/\{/);
  if (inDocs && m && depth >= 3) nested.add(m[1]);
  if (/match \/databases\//.test(line)) inDocs = true;
  depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length - (line.match(/\{[a-zA-Z=*]+\}/g) || []).length * 0;
});
check('sub-collections used in code: ' + [...found].join(', '), found.size > 0);
check('every sub-collection used in the code is backed up', [...found].every(s => covered.has(s)));
check('every nested collection in firestore.rules is backed up (' + ([...nested].join(', ') || 'none') + ')', [...nested].every(s => covered.has(s)));
if (failed) { console.log(failed + ' backup-scope check(s) failed'); process.exit(1); }
console.log('All backup-scope checks passed');
