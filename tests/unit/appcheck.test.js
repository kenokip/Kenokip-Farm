// App Check on backend functions: off by default. ENFORCE_APP_CHECK=true
// makes the app's callables refuse a request without a valid App Check
// token; ENFORCE_APP_CHECK_PAGES=true does the same, separately, for the
// order pages' functions and the receipt check (appCheckPages). Licence
// checks from other farms' sites (appCheckExempt) are never enforced.
// Also checks the browser side (debug provider only on the test copy, the
// order pages start App Check before calling functions) and the staging
// probe tool. Calls the real firebase-functions request handler; nothing
// connects to any project.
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
  delete process.env.ENFORCE_APP_CHECK; delete process.env.ENFORCE_APP_CHECK_PAGES;
  const make = o => https.onCall(Object.assign({ region: 'us-central1' }, o), async () => ({ ok: 1 }));
  const offCode = await call(make({})), offPages = await call(make({ appCheckPages: true }));
  process.env.ENFORCE_APP_CHECK = 'true';
  const onCode = await call(make({})), exemptCode = await call(make({ appCheckExempt: true })), pagesWhileAppOnly = await call(make({ appCheckPages: true }));
  delete process.env.ENFORCE_APP_CHECK; process.env.ENFORCE_APP_CHECK_PAGES = 'true';
  const pagesOn = await call(make({ appCheckPages: true })), appWhilePagesOnly = await call(make({})), exemptPages = await call(make({ appCheckExempt: true }));
  delete process.env.ENFORCE_APP_CHECK_PAGES;
  process.stdout.write = origLog; console.info = quiet;
  check('switches off (default): a call without App Check is still answered', offCode === 200 && offPages === 200);
  check('ENFORCE_APP_CHECK: an app callable without App Check is refused', onCode === 401);
  check('ENFORCE_APP_CHECK alone leaves the order pages\' functions open', pagesWhileAppOnly === 200);
  check('ENFORCE_APP_CHECK_PAGES: an order page function without App Check is refused', pagesOn === 401);
  check('ENFORCE_APP_CHECK_PAGES alone leaves the app callables open', appWhilePagesOnly === 200);
  check('licence check (exempt) answers whichever switch is on', exemptCode === 200 && exemptPages === 200);
  check('the marker options never reach Firebase', !('appCheckPages' in gate.wrapOptions({ appCheckPages: true }).o) && !('appCheckExempt' in gate.wrapOptions({ appCheckExempt: true }).o));

  const src = fs.readFileSync(F('index.js'), 'utf8') + fs.readFileSync(F('receipts.js'), 'utf8');
  const marked = (name, flag) => new RegExp('(exports\\.|const )' + name + ' = onCall\\(\\{[^}]*' + flag + ': true').test(src);
  const pages = ['submitInstallRequest','getInstallOrder','payOrderFee','adminListInstallOrders','adminSetOrderFee','adminMarkInstalled','adminUpdateOrderDetails','adminCancelOrder','adminRecordRefund','verifyReceipt'];
  const missing = pages.filter(n => !marked(n, 'appCheckPages'));
  check('order pages\' functions and the receipt check are in the pages group' + (missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''), missing.length === 0);
  check('nothing else is in the pages group', (src.match(/appCheckPages: true/g) || []).length === pages.length);
  check('only checkLicense is never enforced', marked('checkLicense', 'appCheckExempt') && (src.match(/appCheckExempt: true/g) || []).length === 1);
  const allSrc = fs.readdirSync(F('.')).filter(f => f.endsWith('.js')).map(f => fs.readFileSync(F(f), 'utf8')).join('\n');
  check('no HTTP endpoint (webhooks, sensors) is put behind App Check', !/onRequest\(\{[^}]*enforceAppCheck/.test(allSrc));
  check('no function turns enforcement on by itself', !/enforceAppCheck:\s*true/.test(allSrc));
  const usesHttpCheck = fs.readdirSync(F('.')).filter(f => f.endsWith('.js') && f !== 'appcheckHttp.js' && /checkAppCheck\(/.test(fs.readFileSync(F(f), 'utf8')));
  check('only the badge check (a page) checks App Check among HTTP functions, never webhooks or sensors', usesHttpCheck.join() === 'badges.js');
  check('the badge check follows the pages switch', /ac !== 'VALID' && enforcePages\(\)/.test(fs.readFileSync(F('badges.js'), 'utf8')));

  // Browser side.
  const ROOT = p => path.join(__dirname, '..', '..', p);
  const app = fs.readFileSync(ROOT('app.js'), 'utf8');
  const fnBody = app.slice(app.indexOf('function appCheckDebugSetup'), app.indexOf('function appCheckDebugSetup') + 800);
  check('debug provider is read only on the test copy', /if\(STAGING\.active\)\{ try\{ v = localStorage\.getItem\('kf-appcheck-debug'\)/.test(fnBody));
  check('otherwise any debug token is removed before App Check starts', /delete self\.FIREBASE_APPCHECK_DEBUG_TOKEN/.test(fnBody));
  const init = app.slice(app.indexOf('function initArtifact'), app.indexOf('function initArtifact') + 2500);
  check('app: debug check, then App Check, then Firestore', init.indexOf('appCheckDebugSetup()') < init.indexOf('.activate(') && init.indexOf('.activate(') < init.indexOf('db = firebase.firestore()'));
  check('app: automatic token refresh is on', /ReCaptchaEnterpriseProvider\(APP_CHECK_SITE_KEY\), true\)/.test(init));
  check('app: no FIREBASE_APPCHECK_DEBUG_TOKEN anywhere else', (app.match(/FIREBASE_APPCHECK_DEBUG_TOKEN/g) || []).length === 3);
  for (const page of ['order.html', 'order-admin.html']) {
    const h = fs.readFileSync(ROOT(page), 'utf8');
    check(page + ': loads App Check and farm.config.js', h.includes('firebase-app-check-compat.js') && h.includes('<script src="farm.config.js">'));
    check(page + ': starts App Check (auto-refresh) before calling functions, never with a debug token',
      h.indexOf('.activate(') > 0 && h.indexOf('.activate(') < h.indexOf('firebase.functions()') && /delete self\.FIREBASE_APPCHECK_DEBUG_TOKEN/.test(h) && /ReCaptchaEnterpriseProvider\(APP_CHECK_SITE_KEY\), true\)/.test(h));
  }
  const cfg = fs.readFileSync(ROOT('farm.config.js'), 'utf8');
  check('no reCAPTCHA secret or private key in the site config', !/secret|private_key|BEGIN PRIVATE/i.test(cfg.replace(/\/\/.*$/gm, '')));

  // Staging probe tool.
  const probe = require(ROOT('tools/appcheck-probe.js'));
  let refused = false;
  const tmp = path.join(require('os').tmpdir(), 'kf-probe-prod-config.js');
  fs.writeFileSync(tmp, "window.FARM_CONFIG = { staging: { firebase: { projectId: 'kenokip-farm', apiKey: 'x', appId: 'y' } } };");
  try { probe.stagingConfig(tmp); } catch (e) { refused = /Refusing/.test(e.message); }
  fs.unlinkSync(tmp);
  check('probe refuses the real farm', refused);
  check('probe reads the staging project from farm.config.js', probe.stagingConfig().projectId !== probe.PRODUCTION);
  check('probe sends only reads (GET) and signed-out calls', probe.requests(probe.stagingConfig()).every(r => r.method === 'GET' || (r.kind === 'callable' && JSON.stringify(r.body) === '{"data":{}}')));
  check('probe tells App Check refusals from rule refusals',
    probe.classify('callable', 401, { error: { message: 'Unauthenticated' } }).verdict.startsWith('REFUSED') &&
    !probe.classify('callable', 401, { error: { message: 'Sign in first.' } }).verdict.startsWith('REFUSED') &&
    !probe.classify('rest', 403, { error: { message: 'Missing or insufficient permissions.' } }).verdict.startsWith('REFUSED'));
  check('made-up token looks like a token but is not signed', probe.madeUpToken().split('.').length === 3);
  check('probe never prints the debug token', !/console\.log\([^)]*APPCHECK_DEBUG_TOKEN\b(?! is| to)/.test(fs.readFileSync(ROOT('tools/appcheck-probe.js'), 'utf8')));
  if (failed) { console.log(failed + ' App Check check(s) failed'); process.exit(1); }
  console.log('All App Check switch checks passed');
})();
