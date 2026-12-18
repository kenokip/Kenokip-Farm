// Webhook callbacks must refuse callers when the shared secret is missing or
// wrong ("fail closed"). Runs the real exported handlers with a fake
// request/response; nothing reaches Firebase on the refused path.
//   node unit/webhooks.test.js      (needs ../functions/node_modules)
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-kenokip';
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: 'demo-kenokip', storageBucket: 'demo-kenokip.appspot.com' });
const path = require('path');
const fns = require(path.join(__dirname, '..', '..', 'functions', 'index.js'));
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }
function call(fn, query){
  return new Promise(function(resolve){
    const res = { statusCode: 200, headers: {},
      status(c){ this.statusCode = c; return this; }, set(){ return this; }, setHeader(){ return this; },
      send(){ resolve(this.statusCode); return this; }, json(){ resolve(this.statusCode); return this; }, end(){ resolve(this.statusCode); return this; } };
    const req = { method: 'POST', query: query || {}, body: {}, headers: {}, path: '/', originalUrl: '/', get(){ return ''; }, header(){ return ''; } };
    Promise.resolve().then(function(){ return fn(req, res); }).catch(function(){ resolve('threw'); });
    setTimeout(function(){ resolve('timeout'); }, 4000);
  });
}
(async function(){
  const hooks = ['mpesaB2CTimeout', 'mpesaAccountBalanceTimeout', 'mpesaTransactionStatusTimeout', 'mpesaB2BTimeout', 'intasendSendMoneyWebhook', 'voiceCallback'];
  delete process.env.MPESA_WEBHOOK_SECRET; delete process.env.INTASEND_WEBHOOK_SECRET;
  for (const h of hooks) {
    if (typeof fns[h] !== 'function') { check(h + ' exists', false); continue; }
    check(h + ' refuses when the secret is not set', await call(fns[h], { key: 'anything' }) === 403);
  }
  process.env.MPESA_WEBHOOK_SECRET = 'right-key'; process.env.INTASEND_WEBHOOK_SECRET = 'right-key';
  for (const h of hooks) {
    if (typeof fns[h] !== 'function') continue;
    check(h + ' refuses a wrong key', await call(fns[h], { key: 'wrong-key' }) === 403);
    check(h + ' refuses a missing key', await call(fns[h], {}) === 403);
    check(h + ' lets the right key past the check', (await call(fns[h], { key: 'right-key' })) !== 403);
  }
  console.log(failed ? failed + ' failed' : 'All webhook checks passed.');
  process.exit(failed ? 1 : 0);
})();
