// App Check on backend functions: off by default, and once the owner sets
// ENFORCE_APP_CHECK=true every callable refuses a request without a valid
// App Check token, except the ones marked appCheckExempt (pages that run
// without App Check: the public order page, the order admin page, licence
// checks from other farms' sites, receipt checks). Calls the real
// firebase-functions request handler; nothing connects to any project.
const path = require('path'), fs = require('fs');
const F = p => path.join(__dirname, '..', '..', 'functions', p);
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-kenokip';
const gate = require(F('mfaGate'));
gate.install();
const https = require('module').createRequire(F('package.json'))('firebase-functions/v2/https');
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }
function call(fn){
  return new Promise(resolve => {
    const req = { method: 'POST', headers: { 'content-type': 'application/json' }, body: { data: {} },
      header(n){ return this.headers[n.toLowerCase()]; }, get(n){ return this.headers[n.toLowerCase()]; } };
    const res = { statusCode: 200, status(c){ this.statusCode = c; return this; }, setHeader(){}, set(){ return this; }, getHeader(){}, on(){},
      send(b){ resolve(this.statusCode); }, json(b){ resolve(this.statusCode); }, end(){ resolve(this.statusCode); } };
    fn(req, res);
  });
}
const quiet = console.info; // the SDK logs each verification; keep test output readable
(async () => {
  console.info = () => {};
  const origLog = process.stdout.write.bind(process.stdout);
  process.stdout.write = (s, ...a) => (/callable-request-verification/.test(String(s)) ? true : origLog(s, ...a));
  delete process.env.ENFORCE_APP_CHECK;
  const offFn = https.onCall({ region: 'us-central1' }, async () => ({ ok: 1 }));
  const offCode = await call(offFn);
  process.env.ENFORCE_APP_CHECK = 'true';
  const onFn = https.onCall({ region: 'us-central1' }, async () => ({ ok: 1 }));
  const exemptFn = https.onCall({ region: 'us-central1', appCheckExempt: true }, async () => ({ ok: 1 }));
  const onCode = await call(onFn), exemptCode = await call(exemptFn);
  delete process.env.ENFORCE_APP_CHECK;
  process.stdout.write = origLog; console.info = quiet;
  check('switch off (default): a call without App Check is still answered', offCode === 200);
  check('switch on: a call without App Check is refused', onCode === 401);
  check('switch on: an exempt page\'s function still answers', exemptCode === 200);

  const src = fs.readFileSync(F('index.js'), 'utf8') + fs.readFileSync(F('receipts.js'), 'utf8');
  const exempt = ['submitInstallRequest','getInstallOrder','payOrderFee','checkLicense','verifyReceipt','adminListInstallOrders','adminSetOrderFee','adminMarkInstalled','adminUpdateOrderDetails','adminCancelOrder','adminRecordRefund'];
  const missing = exempt.filter(n => !new RegExp('(exports\\.|const )' + n + ' = onCall\\(\\{[^}]*appCheckExempt: true').test(src));
  check('every function used by a page without App Check is exempt' + (missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''), missing.length === 0);
  const count = (src.match(/appCheckExempt: true/g) || []).length;
  check('nothing else is exempt (' + count + ' marked)', count === exempt.length);
  if (failed) { console.log(failed + ' App Check check(s) failed'); process.exit(1); }
  console.log('All App Check switch checks passed');
})();
