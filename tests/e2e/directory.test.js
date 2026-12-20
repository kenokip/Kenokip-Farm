// Employee directory (L1): search and filters, profiles, the HR edit form,
// own contacts, departments, what an employee and a supervisor can and
// cannot see, phone width, and the "Mark as left" wording.
// The server functions are stood in for here; their own checks are in
// unit/staffdir.test.js and the rules in rules/staffdir.test.mjs.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ok = (c, m) => { console.log((c?'PASS ':'FAIL ')+m); if(!c) process.exitCode = 1; };

const DEPTS = { list:[
  { id:'poultry-operations', name:'Poultry Operations', headUid:'sup1', active:true },
  { id:'dairy-operations', name:'Dairy Operations', headUid:'', active:true },
  { id:'administration', name:'Administration', headUid:'', active:true }
]};
const CLOUD = {
  'users/testadmin':{ role:'administrator', name:'Enock', email:'admin@test.local', employeeNo:'KF-EMP-001', department:'administration' },
  'users/fh1':{ role:'employee', jobTitle:'farmhand', name:'Kip Rotich', email:'kip@test.local', employeeNo:'KF-EMP-002', position:'Poultry attendant', department:'poultry-operations', sector:'poultry', supervisorUid:'sup1', workPhone:'0712345678' },
  'users/sup1':{ role:'employee', jobTitle:'supervisor', name:'Sue Chebet', email:'sue@test.local', employeeNo:'KF-EMP-003', position:'Poultry supervisor', department:'poultry-operations', sector:'poultry', workPhone:'0722000111' },
  'users/fh2':{ role:'employee', jobTitle:'farmhand', name:'Ann Wanjiru', email:'ann@test.local', employeeNo:'KF-EMP-004', position:'Milker', department:'dairy-operations', sector:'dairy' },
  'users/old1':{ role:'employee', jobTitle:'farmhand', name:'Former Worker', email:'old@test.local', employeeNo:'KF-EMP-005', disabled:true, inactive:true },
  'meta/departments': DEPTS,
  'meta/staffDirectory': { version:1 },
  'staffProfiles/fh1':{ employmentStatus:'active', startDate:'2025-02-01', leaveDays:21, contract:'permanent', leadUids:['sup1'], departmentName:'Poultry Operations' },
  'staffProfiles/fh2':{ employmentStatus:'probation', startDate:'2026-10-01', leaveDays:21, leadUids:[] },
  'staffProfiles/sup1':{ employmentStatus:'active', leaveDays:21, leadUids:['sup1'] },
  'staffProfiles/old1':{ employmentStatus:'left', endDate:'2026-06-30', leadUids:[] },
  // Private contacts. The test stand-in has no rules, so these are all
  // present for every viewer: what is checked is that the app only asks
  // for its own (and HR for all) and never shows another person's.
  'staffPrivate/fh1':{ emergencyName:'Mary Rotich', emergencyRelation:'Mother', emergencyPhone:'0799111222', personalPhone:'0700999888' },
  'staffPrivate/fh2':{ emergencyName:'Peter Wanjiru', emergencyRelation:'Brother', emergencyPhone:'0788333444' },
  'staffConfidential/fh2':{ notes:'Confidential probation note' },
  'staffHistory/h1':{ uid:'fh1', atMs:Date.now()-86400000, byUid:'testadmin', byName:'Enock', kind:'department', label:'Department', from:'', to:'Poultry Operations', confidential:false },
  'staffHistory/h2':{ uid:'fh1', atMs:Date.now()-3600000, byUid:'testadmin', byName:'Enock', kind:'emergency', label:'Emergency contact changed', confidential:true }
};
const WHO = {
  owner:{ pre:'', viewport:{width:1366,height:900} },
  fh1:{ pre:'window.__CLAIMS={role:"employee",jobTitle:"farmhand",name:"Kip Rotich"}; window.__UID="fh1";', viewport:{width:390,height:844} },
  sup1:{ pre:'window.__CLAIMS={role:"employee",jobTitle:"supervisor",name:"Sue Chebet"}; window.__UID="sup1";', viewport:{width:1366,height:900} }
};
async function boot(browser, who){
  const ctx = await browser.newContext({ viewport: WHO[who].viewport, serviceWorkers:'block' });
  const page = await ctx.newPage();
  await ctx.addInitScript(() => { try{ localStorage.setItem('kf-sector-films','off'); }catch(e){} });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if(m.type()==='error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const seed = fs.readFileSync(path.join(__dirname,'seed.js'),'utf8'), fake = fs.readFileSync(path.join(__dirname,'fake-firebase.js'),'utf8');
  const post = 'var __extra = '+JSON.stringify(CLOUD)+'; Object.keys(__extra).forEach(function(k){ window.__fakeDocs[k]=__extra[k]; });';
  await page.route(/gstatic\.com\/firebasejs/, r => r.fulfill({ contentType:'application/javascript', body: r.request().url().includes('app-compat') ? WHO[who].pre+seed+fake+post : '' }));
  await page.goto((process.env.APP_URL||'http://127.0.0.1:8765')+'/index.html'); await page.waitForTimeout(1300);
  const pick = await page.$('#panel [data-action^="select-sector"]'); if(pick){ await pick.click(); await page.waitForTimeout(400); }
  const act = a => page.evaluate(a => { const el=document.createElement('button'); el.dataset.action=a; document.body.appendChild(el); el.click(); el.remove(); }, a);
  const setFilter = (key, value) => page.evaluate(([k, v]) => { const el = document.querySelector('[data-change="dir-filter:'+k+'"]'); el.value = v; el.dispatchEvent(new Event('change', {bubbles:true})); }, [key, value]);
  const names = () => page.$$eval('#panel .dir-card .dir-name', els => els.map(e => e.textContent.trim()));
  const lastCall = name => page.evaluate(n => (window.__callArgs||[]).filter(c => c.name===n).pop() || null, name);
  return { page, errors, act, setFilter, names, lastCall };
}

(async () => {
  const browser = await chromium.launch();

  // ---------------- Owner (HR) ----------------
  let { page, errors, act, setFilter, names, lastCall } = await boot(browser, 'owner');
  await act('nav:directory'); await page.waitForTimeout(400);
  let n = await names();
  ok(n.length===4 && !n.includes('Former Worker'), 'directory lists the current team only by default (4, not the one who left)');
  // Search by name and by employee ID
  await setFilter('q', 'kip'); await page.waitForTimeout(200);
  ok(JSON.stringify(await names())===JSON.stringify(['Kip Rotich']), 'search by name finds Kip');
  await setFilter('q', 'KF-EMP-004'); await page.waitForTimeout(200);
  ok(JSON.stringify(await names())===JSON.stringify(['Ann Wanjiru']), 'search by employee ID finds Ann');
  await act('dir-clear'); await page.waitForTimeout(200);
  // Filters
  await setFilter('dept', 'poultry-operations'); await page.waitForTimeout(200);
  ok(JSON.stringify((await names()).sort())===JSON.stringify(['Kip Rotich','Sue Chebet']), 'department filter: Poultry Operations shows Kip and Sue');
  await act('dir-clear'); await setFilter('sector', 'dairy'); await page.waitForTimeout(200);
  ok(JSON.stringify(await names())===JSON.stringify(['Ann Wanjiru']), 'work area filter: Dairy shows Ann');
  await act('dir-clear'); await setFilter('job', 'Poultry supervisor'); await page.waitForTimeout(200);
  ok(JSON.stringify(await names())===JSON.stringify(['Sue Chebet']), 'job title filter shows the supervisor');
  await act('dir-clear'); await setFilter('status', 'probation'); await page.waitForTimeout(200);
  ok(JSON.stringify(await names())===JSON.stringify(['Ann Wanjiru']), 'status filter (HR): On probation shows Ann');
  await setFilter('status', 'left'); await page.waitForTimeout(200);
  ok(JSON.stringify(await names())===JSON.stringify(['Former Worker']), 'status filter (HR): Left shows the former worker — kept, not deleted');
  await act('dir-clear'); await page.waitForTimeout(200);
  // Contact buttons
  const kipCard = await page.$$eval('#panel .dir-card', cs => { const c = cs.find(x => x.textContent.includes('Kip Rotich')); return c ? [...c.querySelectorAll('a')].map(a => a.getAttribute('href')) : []; });
  ok(kipCard.includes('tel:0712345678') && kipCard.includes('https://wa.me/254712345678') && kipCard.some(h => /^mailto:kip@/.test(h)), 'card offers Call, WhatsApp (254…) and Email');
  // Departments card and the "View people" shortcut
  ok((await page.textContent('#panel')).includes('Departments & reporting'), 'HR sees the Departments & reporting card');
  await act('dir-dept:dairy-operations'); await page.waitForTimeout(200);
  ok(JSON.stringify(await names())===JSON.stringify(['Ann Wanjiru']), '"View people" on a department filters the directory');
  await act('dir-clear'); await page.waitForTimeout(200);
  // Profile view: HR sees private and emergency contacts, notes and history
  await act('emp-view:fh2'); await page.waitForTimeout(400);
  let modal = await page.textContent('.modal');
  ok(modal.includes('Peter Wanjiru') && modal.includes('0788333444'), 'HR sees the emergency contact on the profile');
  ok(modal.includes('Confidential probation note'), 'HR sees the HR notes');
  ok(modal.includes('Edit profile'), 'HR has the Edit profile button');
  await act('close-modal'); await page.waitForTimeout(150);
  await act('emp-view:fh1'); await page.waitForTimeout(400);
  modal = await page.textContent('.modal');
  ok(modal.includes('Emergency contact changed') && modal.includes('HR only'), 'HR sees the full profile history, private entries marked "HR only"');
  ok(modal.includes('Reports to') && modal.includes('Sue Chebet'), 'profile shows who the person reports to');
  await act('close-modal'); await page.waitForTimeout(150);
  // Edit (create the profile details, assign department and supervisor)
  await page.evaluate(() => { window.__fnResults = { saveEmployeeProfile:{ ok:true, changed:3 }, saveDepartments:{ ok:true }, migrateStaffDirectory:{ ok:true } }; });
  await act('emp-edit:fh2'); await page.waitForTimeout(400);
  await page.selectOption('.modal [name="department"]', 'poultry-operations');
  await page.selectOption('.modal [name="supervisorUid"]', 'sup1');
  await page.fill('.modal [name="position"]', 'Poultry attendant');
  await page.selectOption('.modal [name="employmentStatus"]', 'active');
  await page.fill('.modal [name="emergencyPhone"]', '0788333445');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(500);
  let call = await lastCall('saveEmployeeProfile');
  ok(call && call.data.uid==='fh2' && call.data.department==='poultry-operations' && call.data.supervisorUid==='sup1' && call.data.position==='Poultry attendant', 'edit sends the department, supervisor and job title to the server');
  ok(call && call.data.employmentStatus==='active' && call.data.emergencyPhone==='0788333445', 'edit sends the status change and the emergency phone');
  ok(!(await page.$('.modal')), 'edit form closes after saving');
  // Own status can't be changed from the form
  await act('emp-edit:testadmin'); await page.waitForTimeout(400);
  ok(await page.$eval('.modal [name="employmentStatus"]', s => s.disabled), 'the owner cannot change their own employment status');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(400);
  call = await lastCall('saveEmployeeProfile');
  ok(call && call.data.uid==='testadmin' && !('employmentStatus' in call.data), 'a disabled status is not sent');
  // Departments form
  await act('emp-depts'); await page.waitForTimeout(300);
  await page.fill('.modal [name="name_3"]', 'Feed Store');
  await page.selectOption('.modal [name="head_1"]', 'fh2');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(400);
  call = await lastCall('saveDepartments');
  const dl = call && call.data.departments || [];
  ok(dl.length===4 && dl.some(d => d.name==='Feed Store' && !d.id && d.active) && dl.some(d => d.id==='dairy-operations' && d.headUid==='fh2'), 'departments form adds a department and sets a head');
  // Manage team: "Mark as left", never a plain delete
  await act('nav:team'); await page.waitForTimeout(500);
  const leftBtn = await page.$('[data-action="delete-staff:fh1"]');
  ok(leftBtn && /Mark as left/.test(await leftBtn.getAttribute('title')), 'Manage team offers "Mark as left (keeps their records)"');
  ok(!(await page.$('[data-action="delete-staff:old1"]')), 'no "Mark as left" for someone who has already left');
  await act('delete-staff:fh1'); await page.waitForTimeout(300);
  const confirmText = await page.textContent('.modal');
  ok(/Nothing is deleted/.test(confirmText) && /Mark as left/.test(confirmText), 'the confirmation says nothing is deleted');
  ok(errors.length===0, 'no JS errors (owner)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await page.context().close();

  // ---------------- Farmhand (ordinary employee), phone width ----------------
  ({ page, errors, act, setFilter, names, lastCall } = await boot(browser, 'fh1'));
  await act('nav:directory'); await page.waitForTimeout(500);
  n = await names();
  ok(n.length===4, 'employee sees the current team in the directory');
  ok(!(await page.$('[data-change="dir-filter:status"]')), 'employee has no employment-status filter');
  ok(!(await page.textContent('#panel')).includes('Departments & reporting'), 'employee does not see the departments management card');
  const sw = await page.evaluate(() => ({ doc:document.documentElement.scrollWidth, win:window.innerWidth }));
  ok(sw.doc <= sw.win + 1, 'directory fits a 390px phone with no sideways scroll ('+sw.doc+' ≤ '+sw.win+')');
  await page.evaluate(() => document.querySelector('.dir-toolbar').scrollIntoView()); await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(__dirname,'out','directory-phone.png'), fullPage:false });
  const q = await page.evaluate(() => (window.__queries||[]).map(x => x.path+' '+JSON.stringify(x.filters)));
  ok(!q.some(x => /^staffPrivate /.test(x)) && !q.some(x => /^staffConfidential /.test(x)), 'employee never asks for the private-contacts or HR-notes collections');
  ok(q.filter(x => /^staffProfiles /.test(x)).every(x => /leadUids/.test(x)), 'employee only asks for employment records they lead (no unrestricted query)');
  // Someone else's profile: no emergency contact, no edit
  await act('emp-view:fh2'); await page.waitForTimeout(400);
  modal = await page.textContent('.modal');
  ok(!modal.includes('Peter Wanjiru') && !modal.includes('0788333444'), "employee does not see a colleague's emergency contact");
  ok(!modal.includes('Confidential probation note') && !modal.includes('Profile history'), "employee does not see a colleague's HR notes or history");
  ok(!modal.includes('Edit profile') && !modal.includes('Change work area'), 'employee has no edit buttons on a colleague');
  ok(!modal.includes('Annual leave') && !modal.includes('On probation'), "employee does not see a colleague's employment record");
  await act('close-modal'); await page.waitForTimeout(150);
  // Own profile: own emergency contact and own history (not the HR-only entry)
  await act('emp-view:fh1'); await page.waitForTimeout(500);
  modal = await page.textContent('.modal');
  ok(modal.includes('Mary Rotich') && modal.includes('0799111222'), 'employee sees their own emergency contact');
  ok(modal.includes('Annual leave') && modal.includes('21 days'), 'employee sees their own employment details');
  ok(modal.includes('Poultry Operations') && !modal.includes('Emergency contact changed'), 'employee sees their own history, without HR-only entries');
  await act('close-modal'); await page.waitForTimeout(150);
  // Own contacts form
  await page.evaluate(() => { window.__fnResults = { updateMyContacts:{ ok:true, changed:1 } }; });
  await act('emp-my-contacts'); await page.waitForTimeout(300);
  ok((await page.textContent('.modal')).includes('only you and HR'), 'own contacts form says who can see the private details');
  await page.fill('.modal [name="emergencyName"]', 'Mary R.');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(400);
  call = await lastCall('updateMyContacts');
  ok(call && call.data.emergencyName==='Mary R.' && !('uid' in call.data), 'own contacts are sent for oneself only (no uid to pick someone else)');
  ok(errors.length===0, 'no JS errors (farmhand)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await page.context().close();

  // ---------------- Supervisor / department head ----------------
  ({ page, errors, act, setFilter, names, lastCall } = await boot(browser, 'sup1'));
  await act('nav:directory'); await page.waitForTimeout(500);
  await act('emp-view:fh1'); await page.waitForTimeout(400);
  modal = await page.textContent('.modal');
  ok(modal.includes('Annual leave') && modal.includes('You see this because you lead'), 'supervisor sees the employment record of a person they lead');
  ok(!modal.includes('Mary Rotich') && !modal.includes('0799111222'), "supervisor does not see that person's emergency contact");
  ok(modal.includes('Change work area') && !modal.includes('Edit profile'), 'supervisor may change the work area, not the full profile');
  await page.evaluate(() => { window.__fnResults = { updateOperationalInfo:{ ok:true } }; });
  await act('emp-area:fh1'); await page.waitForTimeout(300);
  await page.selectOption('.modal [name="sector"]', 'feed');
  await page.click('.modal button[type="submit"]'); await page.waitForTimeout(400);
  call = await lastCall('updateOperationalInfo');
  ok(call && call.data.uid==='fh1' && call.data.sector==='feed', 'supervisor work-area change goes to the server');
  await act('emp-view:fh2'); await page.waitForTimeout(400);
  modal = await page.textContent('.modal');
  ok(!modal.includes('Annual leave') && !modal.includes('Change work area'), 'supervisor sees no employment record or edit for someone outside their team');
  // Payroll stays separate: no pay figures anywhere on a profile
  ok(!/KES|Ksh|salary/i.test(modal), 'no pay information on a profile');
  ok(errors.length===0, 'no JS errors (supervisor)' + (errors.length ? ': '+errors.join(' | ') : ''));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
