// Firebase 10.14.1's prebuilt functions script adds a push token to every
// call when notifications are allowed, but forgets `await` in the try/catch
// around it, so a failed token lookup failed EVERY call (seen live: the
// 2-step sign-in check said "Messaging: We are unable to register the
// default service worker"). app.js wraps that lookup (guardMessagingToken)
// and the site serves firebase-messaging-sw.js. This checks both.
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }
const m = src.match(/  function guardMessagingToken[\s\S]*?\n  }\n/);
check('app.js has guardMessagingToken', !!m);
check('every functions instance is guarded (called from patchFunctionsInstance)', /function patchFunctionsInstance\(fns\)\{[^]*?guardMessagingToken\(fns\);/.test(src));
const ctx = {}; vm.createContext(ctx); vm.runInContext(m[0], ctx);
function fakeFns(getMessagingToken){ return { _delegate: { contextProvider: { getMessagingToken } } }; }
(async () => {
  const rej = fakeFns(() => Promise.reject(new Error('Messaging: We are unable to register the default service worker.')));
  ctx.guardMessagingToken(rej);
  check('a rejected token lookup becomes "no token"', (await rej._delegate.contextProvider.getMessagingToken()) === undefined);
  const thr = fakeFns(() => { throw new Error('sync'); });
  ctx.guardMessagingToken(thr);
  check('a thrown token lookup becomes "no token"', (await thr._delegate.contextProvider.getMessagingToken()) === undefined);
  const ok = fakeFns(() => Promise.resolve('tok-1'));
  ctx.guardMessagingToken(ok);
  check('a working token lookup still passes the token on', (await ok._delegate.contextProvider.getMessagingToken()) === 'tok-1');
  let n = 0; const twice = fakeFns(() => { n++; return Promise.resolve('t'); });
  ctx.guardMessagingToken(twice); ctx.guardMessagingToken(twice);
  await twice._delegate.contextProvider.getMessagingToken();
  check('guarding twice does not wrap twice', n === 1 && twice._delegate.contextProvider.__kfGuarded === true);
  check('an unknown SDK shape is left alone without errors', (() => { try { ctx.guardMessagingToken({}); ctx.guardMessagingToken(null); return true; } catch (e) { return false; } })());
  const sw = path.join(ROOT, 'firebase-messaging-sw.js');
  check('firebase-messaging-sw.js is served from the site root', fs.existsSync(sw));
  const swSrc = fs.existsSync(sw) ? fs.readFileSync(sw, 'utf8') : '';
  check('it uses the same Firebase version as the page', /firebasejs\/10\.14\.1\/firebase-messaging-compat\.js/.test(swSrc) && /firebasejs\/10\.14\.1\/firebase-messaging-compat\.js/.test(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')));
  check('it caches nothing (no fetch handler, no caches API)', !/addEventListener\(['"]fetch/.test(swSrc) && !/caches\./.test(swSrc));
  console.log(failed ? failed + ' failed' : 'All passed');
  process.exit(failed ? 1 : 0);
})();
