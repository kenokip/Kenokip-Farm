// Staff ID badges (functions/badges.js): who may issue them, that a badge
// stops verifying when the person leaves or the badge is replaced, that
// the public check reveals only what is printed on the badge, and the App
// Check handling on the public endpoint. Fake database; no project.
const path = require('path');
const F = p => path.join(__dirname, '..', '..', 'functions', p);
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-kenokip';
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }

function fakeDb(seed){
  const data = JSON.parse(JSON.stringify(seed));
  const docRef = (col, id) => ({ id, path: col + '/' + id,
    get: async () => ({ exists: data[col + '/' + id] !== undefined, id, data: () => JSON.parse(JSON.stringify(data[col + '/' + id])) }),
    set: async (v, o) => { data[col + '/' + id] = (o && o.merge) ? Object.assign({}, data[col + '/' + id] || {}, v) : v; } });
  const db = {
    data,
    collection: (col) => ({
      doc: (id) => docRef(col, id),
      where: (f, op, v) => ({ limit: () => ({ get: async () => {
        const docs = Object.keys(data).filter(k => k.startsWith(col + '/') && data[k][f] === v).map(k => ({ id: k.split('/')[1], data: () => data[k] }));
        return { empty: !docs.length, docs };
      } }) })
    }),
    runTransaction: async (fn) => fn({ get: (ref) => ref.get(), set: (ref, v, o) => ref.set(v, o) })
  };
  return db;
}
const verified = new Set(['good-app-check-token']);
const admin = { appCheck: () => ({ verifyToken: async (t) => { if(!verified.has(t)) throw new Error('bad'); return { appId: 'x' }; } }) };

function callHttp(fn, query, headers){
  return new Promise(resolve => {
    const h = Object.assign({}, headers || {});
    const req = { method: 'GET', query, headers: h, url: '/', get(n){ return h[n.toLowerCase()] || h[n]; }, header(n){ return this.get(n); } };
    const res = { statusCode: 200, headers: {}, set(k, v){ this.headers[k] = v; return this; }, setHeader(k, v){ this.headers[k] = v; }, getHeader(k){ return this.headers[k]; },
      status(c){ this.statusCode = c; return this; }, json(b){ resolve({ status: this.statusCode, body: b, headers: this.headers }); }, send(b){ resolve({ status: this.statusCode, body: b }); }, end(){ resolve({ status: this.statusCode }); }, on(){} };
    fn(req, res);
  });
}

(async () => {
  const logs = []; const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (s, ...a) => { if(/app-check-http|issueStaffBadges|verifyStaffBadge/.test(String(s))){ logs.push(String(s)); return true; } return origWrite(s, ...a); };
  const db = fakeDb({
    'users/fh1abcdef': { name: 'Drill Hand', role: 'employee', jobTitle: 'farmhand', employeeNo: 'KF-EMP-010', email: 'fh1@example.test', phone: '+254700000000', photoURL: null },
    'users/goneabcdef': { name: 'Left Person', role: 'employee', employeeNo: 'KF-EMP-011', disabled: true, inactive: true },
    'users/susabcdef': { name: 'Suspended Person', role: 'employee', employeeNo: 'KF-EMP-012', disabled: true }
  });
  const { triggers } = require(F('badges.js'))(admin, db);
  const issue = (auth, data) => triggers.issueStaffBadges.run({ auth, data });
  const owner = { uid: 'owner', token: { role: 'administrator' } };

  let err = null; try { await issue({ uid: 'fh1abcdef', token: { role: 'employee' } }, { uids: ['fh1abcdef'] }); } catch(e){ err = e; }
  check('an employee cannot issue badges', err && err.code === 'permission-denied');
  err = null; try { await issue(null, { uids: ['fh1abcdef'] }); } catch(e){ err = e; }
  check('signed out cannot issue badges', err && err.code === 'unauthenticated');

  const r1 = await issue(owner, { uids: ['fh1abcdef', 'goneabcdef', 'susabcdef', 'fh1abcdef'] });
  check('badges only for active people, once each', r1.badges.length === 1 && r1.badges[0].uid === 'fh1abcdef' && r1.badges[0].staffNo === 'KF-EMP-010');
  const tok1 = r1.badges[0].token;
  check('token is long and random (≥ 128 bits)', /^[A-Za-z0-9_-]{24,}$/.test(tok1));
  const r2 = await issue(owner, { uids: ['fh1abcdef'] });
  check('printing again keeps the same badge', r2.badges[0].token === tok1 && r2.badges[0].isNew === false);

  const fn = triggers.verifyStaffBadge;
  const v1 = await callHttp(fn, { t: tok1 });
  check('a current badge verifies', v1.body.valid === true && v1.body.name === 'Drill Hand' && v1.body.staffNo === 'KF-EMP-010');
  check('the answer is never cached', v1.headers['Cache-Control'] === 'no-store');
  check('the public check shows nothing beyond the badge (no email or phone)', !JSON.stringify(v1.body).includes('@') && !JSON.stringify(v1.body).includes('+254') && !('uid' in v1.body));

  const r3 = await issue(owner, { uids: ['fh1abcdef'], reissue: true });
  check('replacing a badge gives a new code', r3.badges[0].token !== tok1);
  check('the replaced badge stops verifying', (await callHttp(fn, { t: tok1 })).body.valid === false);
  check('the new badge verifies', (await callHttp(fn, { t: r3.badges[0].token })).body.valid === true);

  db.data['users/fh1abcdef'].inactive = true;
  const v4 = await callHttp(fn, { t: r3.badges[0].token });
  check('someone who left the farm no longer verifies', v4.body.valid === false && v4.body.reason === 'inactive');
  delete db.data['users/fh1abcdef'];
  check('a removed account no longer verifies', (await callHttp(fn, { t: r3.badges[0].token })).body.reason === 'left');
  check('a made-up code is not recognised', (await callHttp(fn, { t: 'AAAAAAAAAAAAAAAAAAAAAAAA' })).body.reason === 'unknown');
  check('garbage is refused without touching the database', (await callHttp(fn, { t: 'x<script>' })).status === 400);

  // App Check on the public endpoint.
  db.data['users/fh1abcdef'] = { name: 'Drill Hand', role: 'employee', employeeNo: 'KF-EMP-010' };
  const good = r3.badges[0].token;
  delete process.env.ENFORCE_APP_CHECK_PAGES;
  logs.length = 0;
  const m1 = await callHttp(fn, { t: good });
  check('switch off: a check without App Check still answers', m1.body.valid === true);
  check('…and is logged as MISSING', logs.some(l => /"appCheck":"MISSING"/.test(l)));
  logs.length = 0;
  await callHttp(fn, { t: good }, { 'x-firebase-appcheck': 'forged' });
  check('a forged token is logged as INVALID', logs.some(l => /"appCheck":"INVALID"/.test(l)));
  process.env.ENFORCE_APP_CHECK_PAGES = 'true';
  check('switch on: no token is refused', (await callHttp(fn, { t: good })).status === 401);
  check('switch on: a forged token is refused', (await callHttp(fn, { t: good }, { 'x-firebase-appcheck': 'forged' })).status === 401);
  const ok = await callHttp(fn, { t: good }, { 'x-firebase-appcheck': 'good-app-check-token' });
  check('switch on: a valid token is answered', ok.status === 200 && ok.body.valid === true);
  delete process.env.ENFORCE_APP_CHECK_PAGES;
  process.stdout.write = origWrite;

  const fs = require('fs');
  const v = fs.readFileSync(path.join(__dirname, '..', '..', 'verify.html'), 'utf8');
  check('verify page uses the test project on staging addresses', /useStaging \? st\.firebase : REAL/.test(v));
  check('verify page escapes what it shows', /function esc\(/.test(v) && !/innerHTML = d\./.test(v));
  check('verify page never uses a debug token', /delete self\.FIREBASE_APPCHECK_DEBUG_TOKEN/.test(v));
  const app = fs.readFileSync(path.join(__dirname, '..', '..', 'app.js'), 'utf8');
  check('the QR code points at the site that printed it', /badgeQrSvg\(badgeVerifyBase\(\) \+ b\.token\)/.test(app));
  if(failed){ console.log(failed + ' badge check(s) failed'); process.exit(1); }
  console.log('All badge checks passed');
})();
