#!/usr/bin/env node
// Checks the browser libraries the app ships (js/) against js/VENDORED.json,
// and that the pages load scripts only from this site or the pinned
// Firebase SDK address. Run: node tools/check-vendored.js
// Used by .github/workflows/dependencies.yml. Reads files only.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'js', 'VENDORED.json'), 'utf8'));
let bad = 0;
const say = (ok, msg) => { console.log((ok ? 'OK   ' : 'FAIL ') + msg); if (!ok) bad++; };

// 1. Every js/ file is listed; third-party ones match their checksum.
const listed = manifest.files;
for (const f of fs.readdirSync(path.join(root, 'js')).filter(n => n.endsWith('.js'))) {
  const rel = 'js/' + f, entry = listed[rel];
  if (!entry) { say(false, rel + ' is not listed in js/VENDORED.json'); continue; }
  if (!entry.sha256) { say(true, rel + ' (first-party)'); continue; }
  const sum = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex');
  say(sum === entry.sha256, rel + ' ' + (entry.package ? entry.package + '@' + entry.version : entry.version) + (sum === entry.sha256 ? '' : ' — checksum differs (' + sum + ')'));
}
for (const rel of Object.keys(listed)) if (!fs.existsSync(path.join(root, rel))) say(false, rel + ' is listed but missing');

// 2. Script sources in the pages and in app.js.
const allowed = manifest.cdnAllowed;
const pages = fs.readdirSync(root).filter(n => n.endsWith('.html')).concat(['app.js', 'sw.js']);
for (const p of pages) {
  const src = fs.readFileSync(path.join(root, p), 'utf8');
  const urls = [];
  src.replace(/<script[^>]+src=["']([^"']+)["']/gi, (m, u) => { urls.push(u); return m; });
  src.replace(/loadScriptOnce\(\s*["']([^"']+)["']/g, (m, u) => { urls.push(u); return m; });
  const outside = urls.filter(u => /^(https?:)?\/\//.test(u) && !allowed.some(a => u.indexOf(a) === 0));
  say(outside.length === 0, p + ': scripts only from this site' + (allowed.length ? ' or the pinned Firebase SDK' : '') + (outside.length ? ' — not allowed: ' + outside.join(', ') : ''));
  if (/cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com/.test(src) && p !== 'sw.js') say(false, p + ' mentions a public CDN');
}
// 3. All pages use the same Firebase SDK version.
const versions = new Set();
for (const p of pages) { const s = fs.readFileSync(path.join(root, p), 'utf8'); (s.match(/firebasejs\/(\d+\.\d+\.\d+)\//g) || []).forEach(v => versions.add(v)); }
say(versions.size <= 1, 'one Firebase SDK version across the pages (' + [...versions].join(', ') + ')');
if (bad) { console.log('\n' + bad + ' problem(s).'); process.exit(1); }
console.log('\nAll browser libraries match js/VENDORED.json.');
