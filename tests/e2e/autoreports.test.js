// Reports → Automated Reports & Email Settings, in the browser with the
// stand-in Firebase. Owner sees everything; the co-administrator manages
// the monthly team report only; employees never see the section.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };
const OUT = path.join(__dirname,'out'); try{ fs.mkdirSync(OUT, {recursive:true}); }catch(e){}
const USERS = { 'users/testadmin':{role:'administrator', name:'Enock', email:'enock@kenokipfarm.co.ke'}, 'users/fh1':{role:'employee', jobTitle:'farmhand', name:'Kip', email:'kip@example.com'} };
const TEAM = { configured:false, recipients:[{uid:'testadmin',tier:'full'},{uid:'fh1',tier:'general'}], skipped:[{uid:'nm',reason:'No registered email address'}],
  team:[ {uid:'testadmin', name:'Enock', email:'en***@kenokipfarm.co.ke', role:'administrator', maxTier:'full', eligible:true, reason:null},
         {uid:'fh1', name:'Kip', email:'ki***@example.com', role:'employee', jobTitle:'farmhand', maxTier:'general', eligible:true, reason:null},
         {uid:'nm', name:'Wanjiru', email:'', role:'employee', jobTitle:'farmhand', maxTier:'general', eligible:false, reason:'No registered email address'},
         {uid:'left', name:'Otieno', email:'ot***@example.com', role:'employee', jobTitle:'vet', maxTier:'general', eligible:false, reason:'Not active (left)'} ] };
async function open(browser, claims, uid, extraDocs, width){
  const ctx = await browser.newContext({ viewport:{width:width||1366, height:900}, serviceWorkers:'block' });
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); localStorage.setItem('kf-motion','off'); }catch(e){} });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => { if(!/serviceWorker/.test(e.message)) errors.push(e.message); }); // the sandboxed preview frame cannot use service workers (expected)
  const docs = Object.assign({}, USERS, extraDocs||{});
  const fake = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8')+'\nwindow.__CLAIMS='+JSON.stringify(claims)+';window.__UID='+JSON.stringify(uid)+';window.__fnResults={getReportRecipients:'+JSON.stringify(TEAM)+
    ',previewReport:{html:"<h1>Monthly Farm Performance Report</h1>",period:"November 2026",pdfBase64:"JVBERi0xLjQK"},sendTestReport:{status:"accepted",to:"en***@kenokipfarm.co.ke"},runReportNow:{period:"Tuesday, 22 December 2026",sent:0,results:["duplicate"]},'+
    'checkEmailSetup:{checkedAtMs:1,account:{ok:true,provider:"Gmail / Google Workspace",account:"in***@kenokipfarm.co.ke",sender:"info@kenokipfarm.co.ke",senderMatchesAccount:true},domain:{domain:"kenokipfarm.co.ke",mx:["aspmx.l.google.com"],mailHost:"Google Workspace",spf:"v=spf1 include:_spf.google.com ~all",dkim:["google"],dmarc:"v=DMARC1; p=none"}}};\n'+
    fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8')+'\nvar __u='+JSON.stringify(docs)+'; Object.keys(__u).forEach(function(k){ window.__fakeDocs[k]=__u[k]; });';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? fake : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1200);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(300); }
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  await act('nav:reports'); await page.waitForTimeout(700);
  const tabs = await page.$$eval('.card-tab', b => b.map(x => x.textContent));
  const ti = tabs.findIndex(x => /Automated Reports/.test(x));
  if(ti !== -1){ await act('card-tab:'+ti); await page.waitForTimeout(400); }
  return { ctx, page, errors, act };
}
(async () => {
  const browser = await chromium.launch();
  setTimeout(() => { console.log('FAIL timed out'); process.exit(1); }, 240000).unref();
  const HIST = { 'reportDeliveries/d1':{report:'daily', periodKey:'2026-12-21', periodLabel:'Monday, 21 December 2026', recipientKey:'owner', recipientName:'Farm owner', to:'en***@kenokipfarm.co.ke', status:'accepted', atMs:Date.now()-86400000, acceptedAtMs:Date.now()-86400000, attempts:1},
    'reportDeliveries/m1':{report:'monthly', periodKey:'2026-11', periodLabel:'November 2026', recipientKey:'fh1', recipientUid:'fh1', recipientName:'Kip', to:'ki***@example.com', tier:'general', status:'failed', error:'The mail server refused it: 550 No such user', attempts:1, nextRetryAtMs:Date.now()+1800000, atMs:Date.now()-3600000},
    'reportDeliveries/m2':{report:'monthly', periodKey:'2026-11', periodLabel:'November 2026', recipientKey:'nm', recipientUid:'nm', recipientName:'Wanjiru', to:'', status:'skipped', reason:'No registered email address', atMs:Date.now()-3700000},
    'meta/reportStatus':{lastRunAtMs:Date.now()-5*60000, lastOkAtMs:Date.now()-5*60000} };
  // ---- owner
  let s = await open(browser, {role:'administrator', name:'Enock'}, 'testadmin', HIST);
  await s.page.waitForTimeout(500);
  let t = (await s.page.textContent('#panel')).replace(/\s+/g,' ');
  ok(t.includes('Automated Reports & Email Settings'), 'owner: the Automated Reports & Email Settings section is on the Reports page');
  ok(!t.includes('Send me today\'s summary now'), 'the old "Email summary" card is replaced');
  ok(await s.page.inputValue('[data-form="rs-identity"] [name="senderEmail"]')==='info@kenokipfarm.co.ke' && await s.page.inputValue('[data-form="rs-identity"] [name="senderName"]')==='Kenokip Farm' && await s.page.inputValue('[data-form="rs-identity"] [name="replyTo"]')==='enock@kenokipfarm.co.ke', 'identity defaults: "Kenokip Farm" <info@kenokipfarm.co.ke>, reply-to enock@kenokipfarm.co.ke');
  ok(await s.page.inputValue('[data-form="rs-daily"] [name="recipient"]')==='enock@kenokipfarm.co.ke' && await s.page.inputValue('[data-form="rs-daily"] [name="time"]')==='19:00', 'daily defaults: 7:00 pm to enock@kenokipfarm.co.ke');
  ok(await s.page.inputValue('[data-form="rs-monthly"] [name="time"]')==='08:00' && await s.page.inputValue('[data-form="rs-monthly"] [name="day"]')==='1', 'monthly defaults: the 1st at 8:00 am');
  ok(!(await s.page.isChecked('[data-form="rs-weekly"] [name="enabled"]')) && !(await s.page.isChecked('[data-form="rs-weekly"] [name="teamDigest"]')), 'weekly report and the old team digest are off by default');
  ok(t.includes('Not active (left)') && t.includes('No registered email address') && await s.page.isDisabled('.rs-rec input[value="nm"]'), 'monthly recipients show who is left out and why; they cannot be ticked');
  const tierOpts = await s.page.$$eval('select[name="tier-fh1"] option', o => o.map(x => x.value));
  ok(tierOpts.join(',')==='auto,general', 'a farmhand can only be given the team edition (never raised)');
  ok(/Running · last check/.test(t), 'scheduler health shows it is running');
  ok(t.includes('Accepted by mail server') && t.includes('Failed — will retry') && t.includes('550 No such user') && /attempt 2 of 3/.test(t), 'delivery history shows accepted / failed-with-reason / retry');
  ok(t.includes('Final delivery and bounces are not reported back'), 'history explains that "accepted" is not "delivered"');
  // Save daily
  await s.page.selectOption('[data-form="rs-daily"] [name="time"]', '18:30');
  await s.page.click('[data-form="rs-daily"] button[type="submit"]'); await s.page.waitForTimeout(300);
  let args = await s.page.evaluate(() => window.__callArgs.filter(c => c.name==='saveReportSettings'));
  ok(args.length===1 && args[0].data.daily.time==='18:30' && args[0].data.daily.recipient==='enock@kenokipfarm.co.ke' && args[0].data.daily.sections.finance===true, 'saving the daily report sends time, recipient and sections to the server');
  // Monthly save with recipients
  await s.page.uncheck('.rs-rec input[value="fh1"]');
  await s.page.click('[data-form="rs-monthly"] button[type="submit"]'); await s.page.waitForTimeout(300);
  args = await s.page.evaluate(() => window.__callArgs.filter(c => c.name==='saveReportSettings'));
  ok(JSON.stringify(args[1].data.monthly.recipients)==='[{"uid":"testadmin","tier":"auto"}]', 'unticking a person removes them from the monthly list');
  // Test, check, preview
  await s.page.click('[data-action="rs-test:daily"]'); await s.page.waitForTimeout(300);
  ok(/Test report accepted by the mail server/.test(await s.page.textContent('body')), '13. "Send a test" reports what the mail server said');
  await s.page.click('[data-action="rs-check"]'); await s.page.waitForTimeout(400);
  await s.page.click('[data-action="rs-preview:monthly"]'); await s.page.waitForTimeout(400);
  ok(await s.page.$('iframe.rs-preview[sandbox=""]') !== null, 'preview opens in a sandboxed frame (no scripts run)');
  args = await s.page.evaluate(() => window.__callArgs.filter(c => c.name==='previewReport'));
  ok(args[0].data.kind==='monthly' && args[0].data.tier==='full', 'preview asks the server for the chosen edition');
  await s.page.evaluate(() => { if(window.closeModal) closeModal(); document.querySelectorAll('.modal-backdrop,.modal').forEach(m=>m.remove()); });
  await s.page.click('[data-action="rs-run:daily"]'); await s.page.waitForTimeout(300);
  ok(/already sent \(use Resend/.test(await s.page.textContent('body')), '8/12. "Send now" when it already went says so instead of sending twice');
  await s.page.screenshot({ path: OUT+'/autoreports-owner.png', fullPage:true });
  ok(!s.errors.length, 'owner: no page errors'+(s.errors.length?' — '+s.errors.join(' | '):''));
  await s.ctx.close();
  // ---- co-administrator
  s = await open(browser, {role:'coadmin', name:'Co'}, 'testadmin', HIST);
  t = (await s.page.textContent('#panel')).replace(/\s+/g,' ');
  ok(await s.page.isDisabled('[data-form="rs-identity"] [name="senderEmail"]') && !(await s.page.$('[data-form="rs-identity"] button[type="submit"]')), 'co-admin: the sender identity is read-only');
  ok(!(await s.page.$('[data-form="rs-daily"]')) && t.includes('Only the owner can see or change it'), 'co-admin: the owner\'s daily report settings are hidden');
  ok(!(await s.page.$('[data-form="rs-weekly"]')), 'co-admin: the weekly owner report is hidden');
  ok(!!(await s.page.$('[data-form="rs-monthly"] button[type="submit"]')), 'co-admin: can manage the monthly team report');
  ok(!t.includes('Monday, 21 December 2026'), 'co-admin: daily delivery history is not shown');
  await s.ctx.close();
  // ---- employee
  s = await open(browser, {role:'employee', jobTitle:'supervisor', name:'Sup'}, 'fh1', HIST);
  t = (await s.page.textContent('body')).replace(/\s+/g,' ');
  ok(!t.includes('Automated Reports') && !(await s.page.$('[data-form^="rs-"]')), '14. an employee never sees the report settings or history');
  const calls = await s.page.evaluate(() => (window.__calls||[]).filter(n => /Report|EmailSetup/.test(n)));
  ok(!calls.length, '14. the app makes no report calls for an employee');
  await s.ctx.close();
  // ---- phone width
  s = await open(browser, {role:'administrator', name:'Enock'}, 'testadmin', HIST, 390);
  const over = await s.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok(over <= 1, 'phone width: the settings do not scroll sideways');
  await s.page.evaluate(() => document.getElementById('automated-reports').scrollIntoView());
  await s.page.screenshot({ path: OUT+'/autoreports-phone.png' });
  await s.ctx.close();
  await browser.close();
})().catch(e => { console.log('FAIL crashed '+e.stack); process.exitCode = 1; });
