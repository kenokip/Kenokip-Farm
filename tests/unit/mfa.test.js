// 2-step sign-in (functions/mfaGate.js, mfa.js): the gate on every callable
// function, entering a code, lockout, recovery codes, and the owner's policy
// switch. Runs the real code with a fake database and fake sign-in service.
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-kenokip';
process.env.FIREBASE_CONFIG = process.env.FIREBASE_CONFIG || JSON.stringify({ projectId: 'demo-kenokip', storageBucket: 'demo-kenokip.appspot.com' });
const path = require('path');
const F = (m) => path.join(__dirname, '..', '..', 'functions', m);
let failed = 0;
function check(name, ok){ console.log((ok ? 'PASS ' : 'FAIL ') + name); if(!ok) failed++; }
async function throwsLike(p, re){ try { await p; return false; } catch (e) { return re.test(String(e.message) + ' ' + JSON.stringify(e.details || {})); } }

(async function(){
  // Sign-in times close to now: owner and finance sign-ins older than 12
  // hours are refused by the gate (mfaGate.js sessionFresh).
  const N = Math.floor(Date.now() / 1000) - 7200;
  // ---- The gate, on the real exported functions -----------------------------
  const fns = require(F('index.js'));
  const owner = (extra) => ({ uid: 'owner', token: Object.assign({ role: 'administrator', auth_time: N + 1000 }, extra || {}) });
  check('unverified sign-in is refused by an ordinary function (listBackups)',
    await throwsLike(fns.listBackups.run({ auth: owner({ mfaReq: true, mfa: [N + 999] }), data: {} }), /mfa-required|authenticator app to finish/));
  check('unverified sign-in is refused by a money function (initiateWithdrawal)',
    await throwsLike(fns.initiateWithdrawal.run({ auth: owner({ mfaReq: true }), data: {} }), /mfa-required|authenticator app to finish/));
  check('a sign-in whose time is on the verified list passes the gate',
    !(await throwsLike(fns.restoreBackup.run({ auth: owner({ mfaReq: true, mfa: [N + 1000] }), data: { mode: 'restore' } }), /mfa-required/)));
  check('people not covered by 2-step sign-in are not affected',
    !(await throwsLike(fns.restoreBackup.run({ auth: owner(), data: { mode: 'restore' } }), /mfa-required/)));
  const gate = require(F('mfaGate.js'));
  delete process.env.ENFORCE_APP_CHECK;
  check('App Check is not enforced on functions until switched on', gate.wrapOptions({ region: 'x' }).o.enforceAppCheck === undefined);
  process.env.ENFORCE_APP_CHECK = 'true';
  check('switched on, every function requires App Check', gate.wrapOptions({ region: 'x' }).o.enforceAppCheck === true);
  check('…except public pages marked exempt (order page, licence, receipts)', gate.wrapOptions({ region: 'x', appCheckExempt: true }).o.enforceAppCheck === undefined && !('appCheckExempt' in gate.wrapOptions({ appCheckExempt: true }).o));
  delete process.env.ENFORCE_APP_CHECK;
  check('a password-only sign-in with an old verified time is still refused', gate.sessionVerified({ mfaReq: true, auth_time: N + 2000, mfa: [N + 1000] }) === false);

  // ---- Codes, lockout, recovery, policy -------------------------------------
  const docs = {}, claims = { owner: { role: 'administrator', jobTitle: null }, co: { role: 'coadmin', jobTitle: null }, fin: { role: 'employee', jobTitle: 'financial' }, hand: { role: 'employee', jobTitle: 'farmhand' } };
  docs['users/owner'] = { role: 'administrator', name: 'Owner', totpEnrolled: true };
  docs['users/co'] = { role: 'coadmin', name: 'Co' };
  docs['users/fin'] = { role: 'employee', jobTitle: 'financial', name: 'Fin', totpEnrolled: true };
  docs['users/hand'] = { role: 'employee', jobTitle: 'farmhand', name: 'Hand' };
  docs['security/owner'] = { totpSecret: 'X' };
  function docRef(p){ return { id: p.split('/')[1],
    get: async () => ({ exists: p in docs, id: p.split('/')[1], data: () => docs[p] }),
    set: async (v, o) => { docs[p] = (o && o.merge) ? Object.assign({}, docs[p] || {}, v) : Object.assign({}, v); } }; }
  let autoId = 0;
  const inColl = (c) => Object.keys(docs).filter(k => k.startsWith(c + '/')).map(k => ({ id: k.split('/')[1], data: () => docs[k] }));
  const db = { collection: (c) => ({ doc: (id) => docRef(c + '/' + id),
    add: async (v) => { const id = 'a' + (++autoId); docs[c + '/' + id] = Object.assign({}, v); return docRef(c + '/' + id); },
    where: (f, op, val) => ({ get: async () => { const d = inColl(c).filter(x => x.data()[f] === val); return { docs: d, forEach: (fn) => d.forEach(fn) }; } }),
    get: async () => ({ docs: inColl(c) }) }) };
  const events = () => Object.keys(docs).filter(k => k.startsWith('accountEvents/')).map(k => docs[k]);
  const admin = { auth: () => ({ getUser: async (uid) => ({ uid, customClaims: claims[uid] }), setCustomUserClaims: async (uid, c) => { claims[uid] = c; } }) };
  const audits = [];
  const { HttpsError } = require('module').createRequire(F('package.json'))('firebase-functions/v2/https');
  const security = { verifyTotpForUid: async (uid, code) => { if (!docs['security/' + uid] || !docs['security/' + uid].totpSecret) throw new HttpsError('failed-precondition', 'Set up first'); if (code !== '123456') throw new HttpsError('invalid-argument', 'wrong'); } };
  const platformFake = { audit: async (a, action, d) => audits.push(action + ' ' + d), allow: async () => true, MAIL_SECRETS: [] };
  const mfa = require(F('mfa.js'))(admin, db, platformFake, security);
  // Security events and step-up use the same fake database.
  require(F('accountsec.js'))(admin, db, platformFake, security, mfa);
  const call = (fn, auth, data) => mfa.triggers[fn].run({ auth, data: data || {} });

  // Policy needs the owner's own code.
  check('turning it on without a valid code is refused', await throwsLike(call('setMfaPolicy', owner(), { level: 'finance', code: '000000' }), /wrong/));
  const r = await call('setMfaPolicy', owner(), { level: 'finance', code: '123456' });
  check('owner turns on 2-step sign-in for admins and finance', r.ok && r.covered === 3 && docs['meta/securitySettings'].mfaFor === 'finance');
  check('the right people are flagged; farmhands are not', claims.owner.mfaReq && claims.co.mfaReq && claims.fin.mfaReq && !claims.hand.mfaReq);
  check('the owner\'s own current sign-in stays usable (no self-lockout)', gate.sessionVerified(Object.assign({}, claims.owner, { auth_time: N + 1000 })));
  check('people not set up yet are listed for the owner', r.notEnrolled.length === 1 && r.notEnrolled[0] === 'Co');
  check('existing role and job are kept on the sign-in token', claims.fin.role === 'employee' && claims.fin.jobTitle === 'financial');
  check('only the owner can change the policy', await throwsLike(call('setMfaPolicy', { uid: 'co', token: { role: 'coadmin', auth_time: N + 5 } }, { level: 'off', code: '123456' }), /Only the farm owner/));

  // Entering a code.
  docs['security/fin'] = { totpSecret: 'Y' };
  const finAuth = { uid: 'fin', token: Object.assign({}, claims.fin, { auth_time: N + 777 }) };
  const v = await call('verifySignInMfa', finAuth, { code: '123456' });
  check('a right code marks this sign-in as verified', v.ok && claims.fin.mfa.includes(N + 777));
  for (let i = 0; i < 4; i++) await call('verifySignInMfa', finAuth, { code: '111111' }).catch(() => {});
  check('5 wrong codes lock code entry for 15 minutes', await throwsLike(call('verifySignInMfa', finAuth, { code: '111111' }), /wrong|Too many/) &&
    await throwsLike(call('verifySignInMfa', finAuth, { code: '123456' }), /Too many/));
  check('the lockout is logged', audits.some(a => /mfa-locked/.test(a)));

  // Recovery codes.
  docs['security/owner'].mfaLockedUntil = null;
  const rc = await call('createRecoveryCodes', { uid: 'owner', token: Object.assign({}, claims.owner, { auth_time: N + 1000 }) });
  check('8 recovery codes are made; only their hashes are stored', rc.codes.length === 8 && docs['security/owner'].mfaRecovery.length === 8 && !JSON.stringify(docs).includes(rc.codes[0]));
  const newSignIn = { uid: 'owner', token: Object.assign({}, claims.owner, { auth_time: N + 5000 }) };
  const ur = await call('verifySignInMfa', newSignIn, { code: rc.codes[0].toLowerCase() });
  check('a recovery code works once (any letter case)', ur.usedRecovery && claims.owner.mfa.includes(N + 5000) && docs['security/owner'].mfaRecovery.length === 7);
  check('the same recovery code can\'t be used again', await throwsLike(call('verifySignInMfa', { uid: 'owner', token: Object.assign({}, claims.owner, { auth_time: N + 6000 }) }, { code: rc.codes[0] }), /wrong/));
  check('using a recovery code is logged', audits.some(a => /mfa-recovery-code-used 7/.test(a)));
  check('only the last 5 verified sign-ins are kept on the token', (() => { claims.owner.mfa = [1,2,3,4,5]; return true; })() &&
    (await mfa.addVerifiedSession('owner', 6), claims.owner.mfa.join() === '2,3,4,5,6'));

  // New accounts and role changes follow the policy.
  const rcf = require(F('mfa.js')).roleClaimsFor;
  check('a new co-admin is covered automatically', (await rcf(db, 'coadmin', null)).mfaReq === true);
  check('a new farmhand is not', (await rcf(db, 'employee', 'farmhand')).mfaReq === undefined);
  await call('setMfaPolicy', owner({ mfaReq: true, mfa: [N + 1000] }), { level: 'off', code: '123456' });
  check('turning it off clears the flag for everyone', !claims.co.mfaReq && !claims.fin.mfaReq && !claims.owner.mfaReq);

  console.log(failed ? failed + ' FAILED' : 'All 2-step sign-in checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
