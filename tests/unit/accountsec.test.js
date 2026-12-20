// Account security (functions/accountsec.js, mfaGate.js): confirming
// sensitive actions ("step-up"), the 12-hour session limit, wrong-password
// reports, new-device alerts and the owner's "Lock account". Runs the real
// code with a fake database and fake sign-in service. No network, no data.
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-kenokip';
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: 'demo-kenokip', storageBucket: 'demo-kenokip.appspot.com' });
const path = require('path'), fs = require('fs');
const F = (m) => path.join(__dirname, '..', '..', 'functions', m);
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }
async function errOf(p){ try { await p; return null; } catch (e) { return e; } }

(async function(){
  const NOW = Math.floor(Date.now() / 1000);
  // ---- 12-hour session limit (mfaGate.js) ------------------------------------
  const gate = require(F('mfaGate.js'));
  const H = 3600;
  check('owner signed in 11 hours ago: session still good', gate.sessionFresh({ role: 'administrator', auth_time: NOW - 11 * H }));
  check('owner signed in 13 hours ago: must sign in again', !gate.sessionFresh({ role: 'administrator', auth_time: NOW - 13 * H }));
  check('co-administrator after 13 hours: must sign in again', !gate.sessionFresh({ role: 'coadmin', auth_time: NOW - 13 * H }));
  check('Financial Staff after 13 hours: must sign in again', !gate.sessionFresh({ role: 'employee', jobTitle: 'financial', auth_time: NOW - 13 * H }));
  check('farmhand after 3 days: not affected (no employee lockout)', gate.sessionFresh({ role: 'employee', jobTitle: 'farmhand', auth_time: NOW - 72 * H }));
  check('supervisor and vet: not affected', gate.sessionFresh({ role: 'employee', jobTitle: 'supervisor', auth_time: 1 }) && gate.sessionFresh({ role: 'employee', jobTitle: 'vet', auth_time: 1 }));
  check('a covered token without a sign-in time is refused', !gate.sessionFresh({ role: 'administrator' }));
  const fns = require(F('index.js'));
  const e1 = await errOf(fns.listBackups.run({ auth: { uid: 'o', token: { role: 'administrator', auth_time: NOW - 13 * H } }, data: {} }));
  check('an old owner sign-in is refused by functions, with reason "session-expired"', e1 && e1.details && e1.details.reason === 'session-expired');
  const e2 = await errOf(fns.reportSignInFailure.run({ auth: { uid: 'o', token: { role: 'administrator', auth_time: NOW - 13 * H } }, data: {} }));
  check('…also by functions that skip the 2-step check', e2 && e2.details && e2.details.reason === 'session-expired');

  // ---- Fake database ----------------------------------------------------------
  const DEL = { __del: true };
  const docs = {};
  let autoId = 0;
  function merge(old, v){ const o = Object.assign({}, old || {}); Object.keys(v).forEach(k => { if (v[k] === DEL) delete o[k]; else o[k] = v[k]; }); return o; }
  function docRef(p){ return { id: p.split('/')[1], path: p,
    get: async () => ({ exists: p in docs, id: p.split('/')[1], data: () => docs[p] }),
    set: async (v, o) => { docs[p] = (o && o.merge) ? merge(docs[p], v) : merge({}, v); } }; }
  const inColl = (c) => Object.keys(docs).filter(k => k.startsWith(c + '/')).map(k => ({ id: k.split('/')[1], data: () => docs[k] }));
  const db = {
    collection: (c) => ({ doc: (id) => docRef(c + '/' + id),
      add: async (v) => { const id = 'a' + (++autoId); docs[c + '/' + id] = Object.assign({}, v); return docRef(c + '/' + id); },
      where: (f, op, val) => ({ get: async () => { const d = inColl(c).filter(x => x.data()[f] === val); return { docs: d, forEach: (fn) => d.forEach(fn) }; } }),
      get: async () => ({ docs: inColl(c) }) }),
    runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, v, o) => r.set(v, o) }),
  };
  const authUsers = {
    owner: { uid: 'owner', email: 'owner@example.test', customClaims: { role: 'administrator' } },
    co: { uid: 'co', email: 'co@example.test', customClaims: { role: 'coadmin' } },
    fin: { uid: 'fin', email: 'fin@example.test', customClaims: { role: 'employee', jobTitle: 'financial' } },
    hand: { uid: 'hand', email: 'hand@example.test', customClaims: { role: 'employee', jobTitle: 'farmhand' } },
  };
  const revoked = [];
  const admin = {
    auth: () => ({
      getUser: async (uid) => { if (!authUsers[uid]) throw new Error('no user'); return authUsers[uid]; },
      getUserByEmail: async (em) => { const u = Object.values(authUsers).find(x => x.email === em); if (!u) throw new Error('no user'); return u; },
      updateUser: async (uid, v) => { Object.assign(authUsers[uid], v); },
      revokeRefreshTokens: async (uid) => { revoked.push(uid); },
    }),
    firestore: { FieldValue: { delete: () => DEL } },
  };
  docs['users/owner'] = { role: 'administrator', email: 'owner@example.test' };
  const audits = [];
  let allowIp = true;
  const platformFake = { audit: async (a, action) => audits.push(action), allow: async () => allowIp, MAIL_SECRETS: [] };
  // checkCode stand-in: "123456" is right; anything else is wrong.
  const { HttpsError } = require('module').createRequire(F('package.json'))('firebase-functions/v2/https');
  const codeCalls = [];
  const mfaFake = { checkCode: async (auth, code, opts) => { codeCalls.push(opts); if (code !== '123456') throw new HttpsError('invalid-argument', 'wrong'); return 'app'; } };
  const accountsec = require(F('accountsec.js'));
  const made = accountsec(admin, db, platformFake, {}, mfaFake);
  const events = (kind) => Object.keys(docs).filter(k => k.startsWith('accountEvents/')).map(k => docs[k]).filter(e => !kind || e.kind === kind);
  const req = (uid, token, data) => ({ auth: { uid, token: Object.assign({ email: (authUsers[uid] || {}).email }, token) }, data: data || {}, rawRequest: { headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120' }, ip: '203.0.113.5' } });

  // ---- Step-up ---------------------------------------------------------------
  docs['security/owner'] = { totpSecret: 'X' };
  const OWN = { role: 'administrator', auth_time: NOW - 600 };
  let e = await errOf(accountsec.requireStepUp(req('owner', OWN), 'change roles'));
  check('with an authenticator app: an action without a code asks for the code', e && e.details && e.details.reason === 'step-up' && e.details.kind === 'code');
  e = await errOf(accountsec.requireStepUp(req('owner', OWN, { stepUp: '000000' }), 'change roles'));
  check('a wrong code is refused', e && e.code === 'permission-denied' && e.details.wrong === true);
  check('…and recorded as a security event', events('step-up-failed').length === 1);
  check('recovery codes are not accepted for confirming actions', codeCalls.every(o => o && o.appOnly === true));
  check('the right code is accepted', await accountsec.requireStepUp(req('owner', OWN, { stepUp: '123456' }), 'change roles') === 'ok');
  check('then no new code for 5 minutes in the same sign-in', await accountsec.requireStepUp(req('owner', OWN), 'change roles') === 'grace');
  e = await errOf(accountsec.requireStepUp(req('owner', { role: 'administrator', auth_time: NOW - 60 }), 'change roles'));
  check('…but a different sign-in (stolen session elsewhere) needs its own code', e && e.details.reason === 'step-up');
  docs['security/owner'].stepUpUntilMs = Date.now() - 1;
  e = await errOf(accountsec.requireStepUp(req('owner', OWN), 'change roles'));
  check('after the 5 minutes a code is needed again', e && e.details.reason === 'step-up');
  e = await errOf(accountsec.requireStepUp(req('co', { role: 'coadmin', auth_time: NOW - 3600 }), 'change pay'));
  check('without an app: a sign-in over 15 minutes ago asks for the password', e && e.details.kind === 'password');
  check('without an app: a sign-in under 15 minutes ago is enough', await accountsec.requireStepUp(req('co', { role: 'coadmin', auth_time: NOW - 300 }), 'change pay') === 'ok');

  // ---- Wrong-password reports -------------------------------------------------
  const report = (email) => made.triggers.reportSignInFailure.run(req('x', {}, { email }));
  const anon = (email) => made.triggers.reportSignInFailure.run({ auth: null, data: { email }, rawRequest: { headers: {}, ip: '198.51.100.9' } });
  let same = true;
  for (let i = 0; i < 4; i++) { const a = await anon('fin@example.test'), b = await anon('nobody@example.test'); same = same && JSON.stringify(a) === JSON.stringify(b); }
  check('the answer is the same whether or not the email has an account (no enumeration)', same);
  check('no event below 5 wrong passwords', events('signin-failures').length === 0);
  await anon('fin@example.test');
  check('5 wrong passwords on a team account: a warning event', events('signin-failures').length === 1 && events('signin-failures')[0].severity === 'warn');
  check('…no event for an email without an account', !events('signin-failures').some(x => x.email === 'nobody@example.test'));
  for (let i = 0; i < 5; i++) await anon('fin@example.test');
  const ten = events('signin-failures').find(x => /^10 /.test(x.detail));
  check('the 10th emails the owner and the account holder', ten && ten.notify && ten.notify.to.indexOf('owner@example.test') >= 0 && ten.notify.to.indexOf('fin@example.test') >= 0);
  check('the account is never locked by wrong passwords (no employee lockout)', !authUsers.fin.disabled);
  check('the counter is stored by a hash, not the email', Object.keys(docs).filter(k => k.startsWith('signInFailures/')).every(k => !/@/.test(k) && !('email' in docs[k])));
  allowIp = false;
  const before = Object.keys(docs).length;
  await anon('fin@example.test');
  check('too many reports from one address are ignored', Object.keys(docs).length === before);
  allowIp = true;
  check('a malformed email is ignored quietly', JSON.stringify(await report('not-an-email')) === JSON.stringify({ ok: true }));

  // ---- New devices --------------------------------------------------------------
  const FIN = { role: 'employee', jobTitle: 'financial', auth_time: NOW - 60 };
  let r = await made.noteDevice(req('fin', FIN).auth, req('fin', FIN), 'device-aaaaaaaa');
  check('the first device ever is remembered without an alert', r.newDevice === false && events('new-device').length === 0);
  r = await made.noteDevice(req('fin', FIN).auth, req('fin', FIN), 'device-aaaaaaaa');
  check('the same device again: no alert', r.newDevice === false);
  r = await made.noteDevice(req('fin', FIN).auth, req('fin', FIN), 'device-bbbbbbbb');
  const nd = events('new-device')[0];
  check('a new device for Financial Staff: event and email to the account holder', r.newDevice && nd && nd.notify && nd.notify.to[0] === 'fin@example.test');
  check('device ids are stored hashed', (docs['security/fin'].devices || []).every(d => !/device-/.test(JSON.stringify(d))));
  const HAND = { role: 'employee', jobTitle: 'farmhand', auth_time: NOW - 60 };
  await made.noteDevice(req('hand', HAND).auth, req('hand', HAND), 'device-cccccccc');
  await made.noteDevice(req('hand', HAND).auth, req('hand', HAND), 'device-dddddddd');
  const ndh = events('new-device').find(x => x.uid === 'hand');
  check('a new device for a farmhand: recorded, no email', ndh && !ndh.notify);
  r = await made.noteDevice(req('fin', FIN).auth, req('fin', FIN), 'bad id!');
  check('a malformed device id is ignored', r.newDevice === false);

  // ---- Lock account ---------------------------------------------------------------
  const lock = (uid, token, data) => made.triggers.lockAccount.run(req(uid, token, data));
  docs['security/fin'] = Object.assign({}, docs['security/fin'], { totpSecret: 'Y', payoutPinHash: 'h', financePinHash: 'h2', mfaRecovery: ['a'] });
  e = await errOf(lock('co', { role: 'coadmin', auth_time: NOW - 60 }, { uid: 'fin' }));
  check('a co-administrator cannot lock accounts', e && e.code === 'permission-denied');
  docs['security/owner'] = { totpSecret: 'X' };
  e = await errOf(lock('owner', OWN, { uid: 'owner' }));
  check('the owner cannot lock their own account here', e && e.code === 'invalid-argument');
  e = await errOf(lock('owner', OWN, { uid: 'fin' }));
  check('locking needs the owner\'s code', e && e.details && e.details.reason === 'step-up');
  check('…and nothing changed without it', !authUsers.fin.disabled && docs['security/fin'].totpSecret === 'Y');
  await lock('owner', OWN, { uid: 'fin', stepUp: '123456', reason: 'phone stolen' });
  check('locked: sign-in disabled and every session ended', authUsers.fin.disabled === true && revoked.indexOf('fin') >= 0);
  check('locked: authenticator, recovery codes and PINs cleared', !('totpSecret' in docs['security/fin']) && !('payoutPinHash' in docs['security/fin']) && !('financePinHash' in docs['security/fin']) && !('mfaRecovery' in docs['security/fin']));
  check('locked: recorded in the change log and as an event emailed to the person', audits.indexOf('account-locked') >= 0 && events('account-locked')[0].notify.to[0] === 'fin@example.test');

  // ---- Sensitive functions all ask for confirmation (source check) ---------------
  const src = (f) => fs.readFileSync(F(f), 'utf8');
  function bodyOf(file, name){ const s = src(file); const i = s.indexOf('const ' + name + ' = onCall'); if (i < 0) return ''; const j = s.indexOf('\n  const ', i + 10); return s.slice(i, j < 0 ? undefined : j); }
  const needStep = [['roles.js','createStaffAccount'],['roles.js','updateStaffAccount'],['roles.js','deleteStaffAccount'],['financeGuard.js','setPayoutPin'],['financeGuard.js','setFinancePin'],
    ['security.js','resetTotp'],['security.js','resetPortalTotp'],['security.js','setFinancePortalPassword'],['farmsettings.js','saveSecuritySettings'],['farmsettings.js','forceSignOut'],
    ['farmsettings.js','saveBackupSettings'],['payroll.js','savePayrollEmployee'],['payroll.js','savePayrollSettings'],['sensors.js','createSensorDevice'],['sensors.js','revokeSensorDevice'],
    ['platform.js','setPermissions'],['mfa.js','createRecoveryCodes']];
  const missing = needStep.filter(([f, n]) => !/requireStepUp\(/.test(bodyOf(f, n)));
  check('every sensitive function asks for confirmation' + (missing.length ? ' (missing: ' + missing.map(x => x[1]).join(', ') + ')' : ''), missing.length === 0);
  check('card payment settings ask for confirmation', /requireStepUp\(request, 'change the card payment settings'\)/.test(src('index.js')));

  console.log(failed ? '\n' + failed + ' account security checks FAILED' : '\nAll account security checks passed.');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
