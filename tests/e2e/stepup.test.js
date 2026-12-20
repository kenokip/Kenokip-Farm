// Account security in the app: confirming sensitive actions (the
// "Confirm it's you" prompt the server asks for), the 12-hour sign-in limit,
// sign-in error wording that never reveals whether an email has an account,
// wrong-password reports, and the owner's security overview with
// "Lock account". Uses the fake Firebase; the real checks are on the server
// (tests/unit/accountsec.test.js).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
async function boot(browser, pre, post){
  const ctx = await browser.newContext({ viewport:{width:1280,height:900}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); localStorage.setItem('kf-intro-seen','1'); localStorage.setItem('kf-intro-mode','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? (pre||'')+seed+fake+(post||'') : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1400);
  return { page, errors };
}
// Starts a call in the page and keeps its outcome in window.__res.
const start = (page, name, data) => page.evaluate(([n, d]) => { window.__res = null; firebase.functions().httpsCallable(n)(d).then(r => { window.__res = {ok:true, data:r.data}; }, e => { window.__res = {ok:false, message:e.message, code:e.code}; }); }, [name, data]);
const res = page => page.evaluate(() => window.__res);
const args = (page, name) => page.evaluate(n => (window.__callArgs||[]).filter(c => c.name===n).map(c => c.data), name);

(async () => {
  const browser = await chromium.launch();

  // ---- Code from the authenticator app ----------------------------------------
  const stepCode = 'function(a){ if(!a || !a.stepUp) return {__error:{code:"functions/failed-precondition", message:"Enter the code from your authenticator app to confirm: set your Payout PIN.", details:{reason:"step-up", kind:"code", what:"set your Payout PIN"}}};'+
    ' if(a.stepUp!=="123456") return {__error:{code:"functions/permission-denied", message:"That code is wrong or already used. Enter the current code from your app.", details:{reason:"step-up", kind:"code", what:"set your Payout PIN", wrong:true}}}; return {ok:true}; }';
  let pre = 'window.__fnResults={ setPayoutPin:'+stepCode+' };';
  let { page, errors } = await boot(browser, pre);
  await start(page, 'setPayoutPin', {pin:'4321'}); await page.waitForTimeout(400);
  ok(await page.$('#stepup-gate') !== null, 'a sensitive action the server wants confirmed opens "Confirm it\'s you"');
  ok(/set your Payout PIN/.test(await page.textContent('#stepup-gate')) && /authenticator app/.test(await page.textContent('#stepup-gate')), 'the prompt says what is being confirmed and asks for the app code');
  await page.fill('#stepup-gate input', '000000'); await page.click('#stepup-gate button[type="submit"]'); await page.waitForTimeout(400);
  ok(await page.$('#stepup-gate') !== null && /wrong/.test(await page.textContent('#stepup-gate')), 'a wrong code: asked again, with the server\'s message');
  await page.fill('#stepup-gate input', '123456'); await page.click('#stepup-gate button[type="submit"]'); await page.waitForTimeout(400);
  let r = await res(page);
  ok(r && r.ok && await page.$('#stepup-gate') === null, 'the right code: the action goes through');
  const sent = await args(page, 'setPayoutPin');
  ok(sent.length === 3 && sent[2].pin === '4321' && sent[2].stepUp === '123456' && !('stepUp' in sent[0]), 'the same request is sent again with the code added');
  // Cancel
  await start(page, 'setPayoutPin', {pin:'1111'}); await page.waitForTimeout(400);
  await page.click('#stepup-cancel'); await page.waitForTimeout(300);
  r = await res(page);
  ok(r && !r.ok && /Not confirmed/.test(r.message) && await page.$('#stepup-gate') === null, 'cancelling stops the action with a clear message');
  ok((await args(page, 'setPayoutPin')).length === 4, '…and nothing is sent again');
  // Other errors pass straight through
  await page.evaluate(() => { window.__fnResults.plainFail = {__error:{code:'functions/permission-denied', message:'Only the farm owner can do this.'}}; });
  await start(page, 'plainFail', {}); await page.waitForTimeout(300);
  r = await res(page);
  ok(r && !r.ok && /Only the farm owner/.test(r.message) && await page.$('#stepup-gate') === null, 'ordinary errors are shown as before, no prompt');
  ok(errors.length === 0, 'no script errors (code)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await page.context().close();

  // ---- Password, for someone without an authenticator app --------------------------
  pre = 'window.__CLAIMS={role:"coadmin", jobTitle:null, name:"Co"}; window.__UID="co1";'+
    'window.__fnResults={ savePayrollSettings:function(a){ if(!(window.__reauths>0 && window.__lastReauthOk)) return {__error:{code:"functions/failed-precondition", message:"Enter your password again to confirm: change the payroll settings.", details:{reason:"step-up", kind:"password", what:"change the payroll settings"}}}; return {ok:true}; } };';
  // Track whether the latest password check passed.
  const post = 'var __u = firebase.auth().currentUser, __re = __u.reauthenticateWithCredential; __u.reauthenticateWithCredential = function(c){ return __re(c).then(function(x){ window.__lastReauthOk = true; return x; }, function(e){ window.__lastReauthOk = false; throw e; }); };';
  ({ page, errors } = await boot(browser, pre, post));
  await start(page, 'savePayrollSettings', {payDay:28}); await page.waitForTimeout(400);
  ok(await page.$('#stepup-gate input[type="password"]') !== null, 'without an app, the prompt asks for the password');
  await page.fill('#stepup-gate input', 'nope-nope'); await page.click('#stepup-gate button[type="submit"]'); await page.waitForTimeout(400);
  ok(/not right/.test(await page.textContent('#stepup-gate .stepup-error')), 'a wrong password is refused in the prompt');
  ok((await page.evaluate(() => (window.__calls||[]).filter(c => c==='reportSignInFailure').length)) === 1, '…and reported as a failed attempt');
  await page.fill('#stepup-gate input', 'right-password'); await page.click('#stepup-gate button[type="submit"]'); await page.waitForTimeout(500);
  r = await res(page);
  ok(r && r.ok && await page.$('#stepup-gate') === null, 'the right password: the action goes through');
  ok(errors.length === 0, 'no script errors (password)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await page.context().close();

  // ---- 12-hour limit reported by the server -----------------------------------------
  pre = 'window.__fnResults={ listBackups:{__error:{code:"functions/unauthenticated", message:"For safety, sign in again.", details:{reason:"session-expired"}}} };';
  ({ page, errors } = await boot(browser, pre));
  await start(page, 'listBackups', {}); await page.waitForTimeout(600);
  const tb = await page.evaluate(() => { const el = document.getElementById('session-timeout-backdrop'); return el && !el.hidden ? el.innerText : ''; });
  ok(/12 hours/.test(tb), 'an expired owner sign-in shows the sign-in-again screen');
  ok(errors.length === 0, 'no script errors (session)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await page.context().close();

  // ---- 12-hour limit in the app itself; employees unaffected ----------------------------
  const old = Math.floor(Date.now()/1000) - 13*3600;
  ({ page, errors } = await boot(browser, 'window.__CLAIMS={role:"administrator", jobTitle:null, name:"Owner", auth_time:'+old+'};'));
  await page.waitForTimeout(15500);
  ok(/12 hours/.test(await page.evaluate(() => { const el = document.getElementById('session-timeout-backdrop'); return el && !el.hidden ? el.innerText : ''; })), 'the owner is signed out by the app after 12 hours signed in');
  await page.context().close();
  ({ page, errors } = await boot(browser, 'window.__CLAIMS={role:"employee", jobTitle:"farmhand", name:"Kip", auth_time:'+(old - 48*3600)+'}; window.__UID="fh1";'));
  await page.waitForTimeout(15500);
  ok(!/12 hours/.test(await page.evaluate(() => { const el = document.getElementById('session-timeout-backdrop'); return el && !el.hidden ? el.innerText : ''; })), 'a farmhand is not signed out by the 12-hour limit');
  ok(errors.length === 0, 'no script errors (timer)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await page.context().close();

  // ---- Sign-in errors never reveal whether the email exists ------------------------------
  async function signInWith(code){
    const b = await boot(browser, 'window.__SIGNED_OUT=true; window.__signInError='+JSON.stringify(code)+';');
    await b.page.evaluate(() => { const el=document.querySelector('[data-action="auth-gate-signin"]'); if(el) el.click(); }); await b.page.waitForTimeout(300);
    await b.page.fill('#auth-email', 'someone@example.test'); await b.page.fill('#auth-password', 'wrongpass1'); await b.page.click('form[data-form="signin"] button[type="submit"]'); await b.page.waitForTimeout(500);
    const text = await b.page.evaluate(() => document.body.innerText);
    const reported = await b.page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='reportSignInFailure').map(c => c.data.email));
    await b.page.context().close();
    return { text, reported };
  }
  const nf = await signInWith('auth/user-not-found'), wp = await signInWith('auth/wrong-password'), ic = await signInWith('auth/invalid-credential');
  const line = t => (t.match(/Sign-in failed[^\n]*/)||[''])[0];
  ok(line(nf.text) && line(nf.text) === line(wp.text) && line(wp.text) === line(ic.text), 'unknown email and wrong password show the same words');
  ok(!/raw firebase text|not found|no user/i.test(nf.text), 'Firebase\'s own error text is never shown');
  ok(nf.reported[0] === 'someone@example.test' && wp.reported.length === 1, 'a failed sign-in is reported (fire-and-forget)');
  const tm = await signInWith('auth/too-many-requests');
  ok(/Too many tries/.test(tm.text) && tm.reported.length === 0, 'too many tries: a wait message, not reported as a wrong password');

  // ---- Password reset: the same answer for every email ------------------------------------
  async function forgot(email, pre2){
    const b = await boot(browser, 'window.__SIGNED_OUT=true;'+(pre2||''));
    await b.page.evaluate(() => { const el=document.querySelector('[data-action="auth-gate-signin"]'); if(el) el.click(); }); await b.page.waitForTimeout(300);
    await b.page.evaluate(() => { const el=document.querySelector('[data-action="auth-gate-forgot"]'); if(el) el.click(); }); await b.page.waitForTimeout(300);
    await b.page.fill('#auth-forgot-email', email); await b.page.click('form[data-form="forgot-password"] button[type="submit"]'); await b.page.waitForTimeout(600);
    const text = await b.page.evaluate(() => document.body.innerText);
    const sent = await b.page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='requestPasswordReset').map(c => c.data.email));
    await b.page.context().close();
    return { text, sent };
  }
  const real = await forgot('fin@example.test'), none = await forgot('nobody@example.test');
  const notice = (t, e) => t.indexOf('If an account exists for '+e+', a reset link is on its way.') >= 0;
  ok(real.sent[0] === 'fin@example.test' && notice(real.text, 'fin@example.test'), 'password reset: the request goes to the server and says a link is on its way');
  ok(notice(none.text, 'nobody@example.test') && !/no account|not found/i.test(none.text), 'password reset: an unknown email gets exactly the same message');
  const lim = await forgot('fin@example.test', 'window.__fnResults={ requestPasswordReset:{__error:{code:"functions/resource-exhausted", message:"Too many reset requests. Wait 15 minutes and try again."}} };');
  ok(/Too many reset requests/.test(lim.text), 'password reset: too many requests are refused with a wait message');

  // ---- Owner's overview and "Lock account" ------------------------------------------------
  const now = Date.now();
  const seedDocs = 'window.__fakeDocs["users/testadmin"] = {role:"administrator", name:"Owner", email:"admin@test.local", totpEnrolled:true};'+
    'window.__fakeDocs["users/co1"] = {role:"coadmin", name:"Cora", email:"co@test.local"};'+
    'window.__fakeDocs["users/fh1"] = {role:"employee", jobTitle:"farmhand", name:"Kip", email:"kip@test.local"};'+
    'window.__fakeDocs["meta/securitySettings"] = {mfaFor:"admins"};'+
    'window.__fakeDocs["accountEvents/e1"] = {atMs:'+(now-3600e3)+', kind:"signin-failures", uid:"co1", email:"co@test.local", detail:"5 wrong passwords today for this account (reported by the app).", severity:"warn", ip:"203.0.113.5"};'+
    'window.__fakeDocs["accountEvents/e2"] = {atMs:'+(now-7200e3)+', kind:"new-device", uid:"fh1", detail:"Signed in on a new device: Android phone.", severity:"info"};';
  ({ page, errors } = await boot(browser, 'window.__fnResults={ lockAccount:function(a){ return {ok:true}; } };', seedDocs));
  await page.evaluate(() => { const el=document.createElement('button'); el.dataset.action='nav:settings'; document.body.appendChild(el); el.click(); el.remove(); }); await page.waitForTimeout(900);
  const body = await page.evaluate(() => document.body.textContent); // cards may be folded on screen
  ok(/Account security — last 7 days/.test(body) && /Account security events/.test(body), 'the owner sees the security overview and events');
  ok(/Wrong passwords/.test(body) && /New device/.test(body), 'events are listed in plain words');
  ok(/Required — not set up/.test(body), 'a co-administrator required to use 2-step but not set up is flagged');
  ok(!/203\.0\.113\.5/.test(body), 'IP addresses are not shown');
  const lockBtns = await page.$$eval('[data-action^="lock-account:"]', els => els.map(e => e.dataset.action));
  ok(lockBtns.indexOf('lock-account:co1') >= 0 && lockBtns.indexOf('lock-account:testadmin') < 0, '"Lock account" is offered for team members, never for the owner');
  await page.evaluate(() => document.querySelector('[data-action="lock-account:co1"]').click()); await page.waitForTimeout(300);
  ok(/Lock Cora\?/.test(await page.evaluate(() => document.body.innerText)), 'locking asks for confirmation first');
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /^Lock account$/.test(x.textContent.trim()) && !x.dataset.action); if(b) b.click(); }); await page.waitForTimeout(400);
  ok((await args(page, 'lockAccount')).some(d => d.uid === 'co1'), 'confirming sends the lock request for that person');
  ok(errors.length === 0, 'no script errors (overview)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await page.context().close();

  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
