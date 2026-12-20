// Sign-in second step ("2-step sign-in"), the server-side gate.
//
// When the owner turns 2-step sign-in on (Settings → Team security), the
// people it covers get `mfaReq: true` in their sign-in token. Such a
// person's powers only work in a sign-in where they have also entered a
// code from their authenticator app: functions/mfa.js then adds that
// sign-in's time (`auth_time`) to the token's `mfa` list. A password alone
// — say, a stolen one — gives a new sign-in time that is not on the list.
//
// This file makes every callable function check that, without editing each
// one: it wraps `onCall` before any other file loads it (index.js requires
// this first). The few functions needed to get through the check (status,
// entering a code, first-time authenticator setup) pass `mfaExempt: true`.
// The database rules make the same check (mfaOk() in firestore.rules).
'use strict';

const https = require('firebase-functions/v2/https');

function sessionVerified(token) {
  if (!token || token.mfaReq !== true) return true;
  const list = Array.isArray(token.mfa) ? token.mfa : [];
  return token.auth_time != null && list.indexOf(token.auth_time) >= 0;
}

// Owner, co-administrators and Financial Staff sign in again after 12
// hours, however active they are (the same limit is in the database and
// file rules, sessionFresh()). A stolen or forgotten-open session then
// stops working by itself. Everyone else keeps the app's inactivity
// sign-out only.
const MAX_SESSION_S = 12 * 3600;
function sensitiveToken(token) {
  return !!token && (token.role === 'administrator' || token.role === 'coadmin' || (token.role === 'employee' && token.jobTitle === 'financial'));
}
function sessionFresh(token, nowMs) {
  if (!sensitiveToken(token)) return true;
  const at = Number(token.auth_time);
  return isFinite(at) && at > 0 && ((nowMs || Date.now()) / 1000 - at) < MAX_SESSION_S;
}

function gate(handler, opts) {
  opts = opts || {};
  return function (request, response) {
    const token = request && request.auth && request.auth.token;
    if (token && !sessionFresh(token)) {
      throw new https.HttpsError('unauthenticated', 'For safety, sign in again (owner and finance accounts sign in again every 12 hours).', { reason: 'session-expired' });
    }
    if (!opts.mfaExempt && token && !sessionVerified(token)) {
      throw new https.HttpsError('permission-denied', 'Enter the code from your authenticator app to finish signing in.', { reason: 'mfa-required' });
    }
    return handler(request, response);
  };
}

// App Check on callable functions, in the same place. Two switches, both
// off until the owner approves enforcement (docs/APP-CHECK-AND-API-KEY.md),
// set in functions/.env.<project id> and deployed:
//   ENFORCE_APP_CHECK=true        the farm app's callables;
//   ENFORCE_APP_CHECK_PAGES=true  the functions used by the order pages and
//                                 the receipt check (`appCheckPages: true`),
//                                 a separate step because those pages
//                                 only started sending App Check later.
// Until then every call is still accepted and the function logs show
// whether it carried a valid token. `appCheckExempt: true` (licence checks
// from other farms' own websites, which can't carry this project's App
// Check) is never enforced.
function flag(name) { return String(process.env[name] || '').toLowerCase() === 'true'; }
function enforceAppCheck() { return flag('ENFORCE_APP_CHECK'); }

function wrapOptions(opts) {
  const o = Object.assign({}, opts || {});
  const mfaExempt = o.mfaExempt === true, appCheckExempt = o.appCheckExempt === true, pages = o.appCheckPages === true;
  delete o.mfaExempt; delete o.appCheckExempt; delete o.appCheckPages;
  const on = appCheckExempt ? false : (pages ? flag('ENFORCE_APP_CHECK_PAGES') : flag('ENFORCE_APP_CHECK'));
  if (on && o.enforceAppCheck === undefined) o.enforceAppCheck = true;
  return { o, mfaExempt };
}

let installed = false;
function install() {
  if (installed) return;
  installed = true;
  const original = https.onCall;
  https.onCall = function (opts, handler) {
    if (typeof opts === 'function') { handler = opts; opts = {}; }
    const w = wrapOptions(opts);
    return original(w.o, gate(handler, { mfaExempt: w.mfaExempt }));
  };
}

module.exports = { install, sessionVerified, sessionFresh, sensitiveToken, MAX_SESSION_S, gate, wrapOptions };
