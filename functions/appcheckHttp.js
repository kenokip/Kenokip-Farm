// App Check for plain HTTP functions that a browser page calls (callable
// functions get this from Firebase; HTTP functions have to do it
// themselves). Today only verifyStaffBadge, called by verify.html.
//
// Reads the X-Firebase-AppCheck header and verifies it with the Admin SDK:
//   VALID    a real token from one of this project's registered apps;
//   MISSING  no token (scripts, or App Check not set up on the page);
//   INVALID  a token that failed (forged, expired, another project).
// Every result is logged (label app-check-http) so it can be watched the
// same way as the callables. A request is refused only when `enforce` is
// true, which the caller ties to ENFORCE_APP_CHECK_PAGES (off by default).
// Never used on payment webhooks or sensors: those aren't browsers and
// keep their own secrets.
const logger = require('firebase-functions/logger');

async function checkAppCheck(admin, req, name) {
  const token = (req.get && req.get('X-Firebase-AppCheck')) || (req.headers && req.headers['x-firebase-appcheck']) || '';
  let status = 'MISSING';
  if (token) {
    try { await admin.appCheck().verifyToken(token); status = 'VALID'; }
    catch (e) { status = 'INVALID'; }
  }
  logger.info('App Check on HTTP request', { fn: name, appCheck: status, 'logging.googleapis.com/labels': { 'firebase-log-type': 'app-check-http' } });
  return status;
}

function enforcePages() { return String(process.env.ENFORCE_APP_CHECK_PAGES || '').toLowerCase() === 'true'; }

module.exports = { checkAppCheck, enforcePages };
