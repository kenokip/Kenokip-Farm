#!/usr/bin/env node
// App Check probe for the TEST project (staging) only.
//
// Sends the same harmless requests to Firestore, Storage and two callable
// functions with different App Check tokens, and reports how each service
// answers:
//   missing   no App Check token at all (what a script would send);
//   invalid   a made-up token;
//   valid     a real token, obtained by exchanging a DEBUG token that the
//             owner registered in the TEST project's console;
//   expired   a real token saved by an earlier run, once it has expired.
//
// Every request is read-only and signed out: it reads a document and a
// file that don't need to exist, calls getMfaStatus (answers "Sign in
// first." when signed out) and getInstallOrder with no order id (answers
// "Missing order id."). Nothing is written anywhere.
//
// Use (from the repository folder, on the owner's computer):
//   set APPCHECK_DEBUG_TOKEN=<debug token registered in the TEST project>
//   node tools/appcheck-probe.js
// The debug token is read from the environment only, never printed, and
// never sent anywhere except the test project's App Check exchange.
// Without it the "valid" and "expired" rows are skipped.
//
// The project and web app come from farm.config.js → staging.firebase.
// The tool refuses to run against the real farm (kenokip-farm).
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), vm = require('vm');

const PRODUCTION = 'kenokip-farm';
const SAVED = path.join(os.tmpdir(), 'kf-appcheck-probe-token.json');

function stagingConfig(file) {
  const src = fs.readFileSync(file || path.join(__dirname, '..', 'farm.config.js'), 'utf8');
  const ctx = { window: {} };
  vm.runInNewContext(src, ctx);
  const st = (ctx.window.FARM_CONFIG && ctx.window.FARM_CONFIG.staging) || {};
  const fb = st.firebase;
  if (!fb || !fb.projectId || !fb.apiKey || !fb.appId) throw new Error('farm.config.js has no staging.firebase settings.');
  if (fb.projectId === PRODUCTION) throw new Error('Refusing: this tool only runs against the test project, never ' + PRODUCTION + '.');
  return fb;
}

// What the answer means. App Check refusals are recognised by their
// message; anything else means the request got past App Check and the
// usual rules decided (which is all a "not enforced" service does).
function classify(kind, status, body) {
  const msg = (body && ((body.error && (body.error.message || body.error.status)) || body.message)) || '';
  if (kind === 'callable') {
    if (status === 401 && /^Unauthenticated$/.test(msg)) return { verdict: 'REFUSED by App Check', msg };
    return { verdict: 'passed App Check', msg };
  }
  if (/app ?check/i.test(msg)) return { verdict: 'REFUSED by App Check', msg };
  return { verdict: 'passed App Check', msg };
}

function requests(fb) {
  const region = 'us-central1';
  const fn = n => 'https://' + region + '-' + fb.projectId + '.cloudfunctions.net/' + n;
  return [
    { name: 'Firestore read', kind: 'rest', method: 'GET',
      url: 'https://firestore.googleapis.com/v1/projects/' + fb.projectId + '/databases/(default)/documents/meta/farmProfile?key=' + fb.apiKey },
    { name: 'Storage read', kind: 'rest', method: 'GET',
      url: 'https://firebasestorage.googleapis.com/v0/b/' + fb.storageBucket + '/o/' + encodeURIComponent('attachments/expense/connection-check/none.jpg') },
    { name: 'App callable (getMfaStatus)', kind: 'callable', method: 'POST', url: fn('getMfaStatus'), body: { data: {} } },
    { name: 'Order page callable (getInstallOrder)', kind: 'callable', method: 'POST', url: fn('getInstallOrder'), body: { data: {} } }
  ];
}

async function send(r, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['X-Firebase-AppCheck'] = token;
  try {
    const res = await fetch(r.url, { method: r.method, headers, body: r.body ? JSON.stringify(r.body) : undefined });
    let body = null; try { body = await res.json(); } catch (e) {}
    return Object.assign({ status: res.status }, classify(r.kind, res.status, body));
  } catch (e) {
    return { status: 0, verdict: 'network error', msg: e.message };
  }
}

async function exchangeDebugToken(fb, debugToken) {
  const url = 'https://content-firebaseappcheck.googleapis.com/v1/projects/' + fb.projectId + '/apps/' + fb.appId + ':exchangeDebugToken?key=' + fb.apiKey;
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ debugToken }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.token) throw new Error('Debug token exchange failed (' + res.status + '): ' + ((body.error && body.error.message) || 'no token') + '. Is it registered in the TEST project (App Check → Apps → Manage debug tokens)?');
  const ttlS = parseFloat(String(body.ttl || '3600s')) || 3600;
  return { token: body.token, expiresAt: Date.now() + ttlS * 1000 };
}

// A token shaped like a real one (three base64url parts) but not signed by
// Google: what someone guessing or forging a token would send.
function madeUpToken() {
  const b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  return b({ alg: 'RS256', typ: 'JWT', kid: 'made-up' }) + '.' + b({ sub: 'made-up', exp: Math.floor(Date.now() / 1000) + 3600 }) + '.' + Buffer.from('not-a-signature').toString('base64url');
}

function loadSaved(projectId) {
  try { const s = JSON.parse(fs.readFileSync(SAVED, 'utf8')); return s.projectId === projectId ? s : null; } catch (e) { return null; }
}

async function main() {
  const fb = stagingConfig(process.argv.includes('--config') ? process.argv[process.argv.indexOf('--config') + 1] : null);
  const rows = requests(fb);
  const cases = [['missing', null], ['invalid', madeUpToken()]];
  const debug = process.env.APPCHECK_DEBUG_TOKEN;
  const saved = loadSaved(fb.projectId);
  const notes = [];
  if (debug) {
    const fresh = await exchangeDebugToken(fb, debug);
    cases.push(['valid', fresh.token]);
    if (saved && saved.expiresAt < Date.now() - 60000) cases.push(['expired', saved.token]);
    else notes.push(saved ? 'expired: the saved token is still valid until ' + new Date(saved.expiresAt).toISOString() + '; run again after that.' : 'expired: no saved token yet; run again in about an hour.');
    if (!saved || saved.expiresAt < Date.now() - 60000) {
      try { fs.writeFileSync(SAVED, JSON.stringify({ projectId: fb.projectId, token: fresh.token, expiresAt: fresh.expiresAt }), { mode: 0o600 }); } catch (e) {}
    }
  } else {
    notes.push('valid/expired: skipped (set APPCHECK_DEBUG_TOKEN to a debug token registered in the TEST project).');
  }
  console.log('App Check probe · project ' + fb.projectId + ' · ' + new Date().toISOString());
  for (const [label, token] of cases) {
    for (const r of rows) {
      const out = await send(r, token);
      console.log([label.padEnd(8), r.name.padEnd(38), String(out.status).padEnd(4), out.verdict.padEnd(22), (out.msg || '').slice(0, 70)].join(' '));
    }
  }
  notes.forEach(n => console.log('note: ' + n));
  console.log('Read it as: with enforcement OFF every row says "passed App Check" (the request is only counted);');
  console.log('with enforcement ON, missing / invalid / expired should say REFUSED and valid should say passed.');
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { stagingConfig, classify, requests, madeUpToken, PRODUCTION };
