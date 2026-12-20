// 2-step sign-in screen: someone covered sees the code screen before the
// farm loads; a wrong code is refused; the right one opens the app. Someone
// not yet set up is walked through the authenticator setup and shown
// recovery codes. The owner's switch sends the level and their code.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
async function boot(browser, pre){
  const ctx = await browser.newContext({ viewport:{width:1280,height:900}, serviceWorkers:'block' });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? pre+seed+fake : '' }));
  await page.route(/qrcode/, r => r.fulfill({ contentType:'application/javascript', body:'window.QRCode=function(el){el.innerHTML="<i>qr</i>"};window.QRCode.CorrectLevel={M:0};' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1400);
  return { page, errors };
}
const farmLoaded = p => p.evaluate(() => (window.__queries||[]).length > 0 || Object.keys(window.__listeners||{}).length > 0 || !!document.querySelector('#nav [data-action^="nav:"]'));
(async () => {
  const browser = await chromium.launch();
  // ---- Covered and set up: enter a code -----------------------------------
  let pre = 'window.__CLAIMS={role:"administrator", jobTitle:null, name:"Owner", mfaReq:true, auth_time:100, mfa:[50]};'+
    'window.__fnResults={ getMfaStatus:{required:true, verified:false, enrolled:true, policy:"admins"},'+
    ' verifySignInMfa:function(a){ if(a.code!=="123456") return {__error:{message:"That code is wrong or already used."}}; window.__CLAIMS.mfa=[50,100]; return {ok:true}; } };';
  let { page, errors } = await boot(browser, pre);
  ok(await page.$('#mfa-gate') !== null && /authenticator app/.test(await page.textContent('#mfa-gate')), 'covered owner sees the code screen after the password');
  ok(!(await page.evaluate(() => (window.__queries||[]).some(q => /incomes|expenses/.test(q.path)))), 'money records are not requested before the code');
  await page.fill('#mfa-gate input[name="code"]', '111111'); await page.click('#mfa-gate button[type="submit"]'); await page.waitForTimeout(500);
  ok(/wrong/.test(await page.textContent('#mfa-gate .mfa-error')), 'a wrong code is refused with a message');
  await page.fill('#mfa-gate input[name="code"]', '123456'); await page.click('#mfa-gate button[type="submit"]'); await page.waitForTimeout(1200);
  ok(await page.$('#mfa-gate') === null, 'the right code closes the screen');
  ok(/Sign out|Dashboard|Today/i.test(await page.evaluate(() => document.body.innerText)), 'the app opens after the code');
  ok(errors.length === 0, 'no script errors (code screen)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await page.context().close();

  // ---- Covered, not set up yet: setup, then recovery codes ----------------
  pre = 'window.__CLAIMS={role:"employee", jobTitle:"financial", name:"Fin", mfaReq:true, auth_time:200};'+
    'window.__fnResults={ getMfaStatus:{required:true, verified:false, enrolled:false},'+
    ' startTotpEnrollment:{secret:"JBSWY3DPEHPK3PXP", otpauthUri:"otpauth://totp/x?secret=JBSWY3DPEHPK3PXP"},'+
    ' confirmTotpEnrollment:function(a){ window.__CLAIMS.mfa=[200]; return {ok:true, refresh:true}; },'+
    ' createRecoveryCodes:{codes:["ABCD-EFGH","JKLM-NPQR","STUV-WXYZ","2345-6789","AB23-CD45","EF67-GH89","JK23-LM45","NP67-QR89"]} };';
  ({ page, errors } = await boot(browser, pre));
  const t1 = await page.textContent('#mfa-gate');
  ok(/Set up an authenticator app/.test(t1) && /JBSWY3DPEHPK3PXP/.test(t1), 'someone not set up is shown the setup with a QR code and key');
  await page.fill('#mfa-gate input[name="code"]', '654321'); await page.click('#mfa-gate button[type="submit"]'); await page.waitForTimeout(800);
  const t2 = await page.textContent('#mfa-gate');
  ok(/recovery codes/i.test(t2) && /ABCD-EFGH/.test(t2) && (t2.match(/[A-Z0-9]{4}-[A-Z0-9]{4}/g)||[]).length === 8, 'after setup, 8 recovery codes are shown once');
  await page.click('#mfa-done'); await page.waitForTimeout(1200);
  ok(await page.$('#mfa-gate') === null, 'continuing opens the app');
  ok(errors.length === 0, 'no script errors (setup)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await page.context().close();

  // ---- Not covered: no screen at all; owner switch -----------------------------
  pre = 'window.__fnResults={ setMfaPolicy:function(a){ return {ok:true, level:a.level, covered:2, notEnrolled:["Co"]}; } };';
  ({ page, errors } = await boot(browser, pre));
  ok(await page.$('#mfa-gate') === null, 'people not covered never see the code screen');
  await page.evaluate(() => { const el=document.createElement('button'); el.dataset.action='nav:settings'; document.body.appendChild(el); el.click(); el.remove(); }); await page.waitForTimeout(700);
  ok(await page.$('form[data-form="mfa-policy"]') !== null, 'owner sees the 2-step sign-in switch in Team security');
  await page.evaluate(() => { const f = document.querySelector('form[data-form="mfa-policy"]'); f.elements.level.value = 'admins'; f.elements.code.value = '123456'; f.requestSubmit(); });
  await page.waitForTimeout(600);
  const sent = await page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='setMfaPolicy').map(c => c.data));
  ok(sent.length === 1 && sent[0].level === 'admins' && sent[0].code === '123456', 'the switch sends the level and the owner\'s code');
  await page.evaluate(() => { const el=document.createElement('button'); el.dataset.action='connection-check'; document.body.appendChild(el); el.click(); el.remove(); }); await page.waitForTimeout(800);
  const cc = await page.evaluate(() => (document.getElementById('conn-check')||{}).textContent || '');
  ok(/Sign-in/.test(cc) && /Database/.test(cc) && /Backend functions/.test(cc) && /App Check/.test(cc) && !/checking…/.test(cc), 'connection check runs a request to each service and reports');
  await page.evaluate(() => { const el=document.createElement('button'); el.dataset.action='reset-user-totp:u-lost-phone'; document.body.appendChild(el); el.click(); el.remove(); }); await page.waitForTimeout(300);
  await page.click('#confirm-yes-btn'); await page.waitForTimeout(500);
  const reset = await page.evaluate(() => (window.__callArgs||[]).filter(c => c.name==='resetTotp').map(c => c.data));
  ok(reset.length === 1 && reset[0].uid === 'u-lost-phone', 'the owner can reset a teammate\'s authenticator (lost phone) after confirming');
  ok(errors.length === 0, 'no script errors (settings)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await browser.close();
})();
