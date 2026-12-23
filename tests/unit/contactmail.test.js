// Contact email routing (functions/careers.js): enquiry and application
// alerts go to the farm's contact email (Settings → Contact details,
// meta/contactInfo.email), falling back to the sending mailbox; emails to
// customers and applicants carry that address as Reply-To. Fake database and
// fake mail sender: nothing is sent.
const path = require('path');
const Module = require('module');
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const FN = path.join(__dirname, '..', '..', 'functions');

const realLoad = Module._load;
Module._load = function (req) {
  if (req === './push' || /[\\/]push$/.test(req)) return { sendUrgentPush: async function () {} };
  return realLoad.apply(this, arguments);
};

function makeDb(seed) {
  const store = new Map(Object.entries(seed || {}).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  let n = 0;
  const snap = (p) => ({ id: p.split('/').pop(), ref: docRef(p), exists: store.has(p), data: () => store.has(p) ? JSON.parse(JSON.stringify(store.get(p))) : undefined });
  function docRef(p) {
    return { id: p.split('/').pop(), path: p, get: async () => snap(p),
      set: async (v, o) => { store.set(p, o && o.merge && store.has(p) ? Object.assign(store.get(p), JSON.parse(JSON.stringify(v))) : JSON.parse(JSON.stringify(v))); },
      delete: async () => { store.delete(p); } };
  }
  function query(col, filters) {
    return { where: (f, op, v) => query(col, filters.concat([[f, op, v]])),
      get: async () => { const docs = [...store.keys()].filter(k => k.startsWith(col + '/') && k.split('/').length === 2).map(snap)
        .filter(s => filters.every(([f, op, v]) => op === 'in' ? v.indexOf(s.data()[f]) !== -1 : s.data()[f] === v)); return { docs, forEach: (f) => docs.forEach(f) }; } };
  }
  return {
    store,
    collection: (c) => Object.assign(query(c, []), { doc: (id) => docRef(c + '/' + (id || ('auto' + (++n)))), add: async (v) => { const r = docRef(c + '/auto' + (++n)); await r.set(v); return r; } }),
    runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, v, o) => r.set(v, o) }),
    batch: () => { const ops = []; return { set: (r, v) => ops.push(() => r.set(v)), commit: async () => { for (const o of ops) await o(); } }; },
  };
}

const GMAIL = 'farm.sender@gmail.com';
function setup(contactEmail) {
  const seed = { 'jobs/j1': { title: 'Farm hand', status: 'open' }, 'users/owner': { role: 'administrator', name: 'Owner' },
    'applications/a1': { ref: 'KF-APP-0001', name: 'Jane Applicant', email: 'jane.applicant@example.com', jobTitle: 'Farm hand', status: 'new', history: [] },
    'contactMessages/m1': { ref: 'KF-MSG-0001', name: 'Sam Buyer', email: 'sam.buyer@example.com', subject: 'Eggs', message: 'Do you deliver?', status: 'new' } };
  if (contactEmail !== undefined) seed['meta/contactInfo'] = { email: contactEmail, phone: '0700 000000' };
  const db = makeDb(seed);
  delete require.cache[require.resolve(path.join(FN, 'careers'))];
  const sent = [];
  const templates = require(path.join(FN, 'mailer'))({ firestore: { FieldValue: {} } }, db).templates;
  const platform = {
    audit: async () => {}, allow: async () => true, MAIL_SECRETS: [], mailCreds: () => ({ user: GMAIL, pass: 'not-a-real-password' }),
    mailer: { templates, send: async (creds, to, tpl, type) => { sent.push({ to, replyTo: tpl.replyTo, type }); return { status: 'sent' }; } },
    requireAdminLevel: (r) => r.auth, requireOwner: (r) => r.auth,
  };
  const admin = { firestore: { FieldValue: { increment: () => 1 } }, storage: () => ({}) };
  const mod = require(path.join(FN, 'careers'))(admin, db, platform);
  return { db, sent, t: mod.triggers, x: mod._test };
}
const owner = (data) => ({ auth: { uid: 'owner', token: { role: 'administrator' } }, data, rawRequest: { ip: '1.2.3.4', headers: {} } });
const visitor = (data) => ({ data, rawRequest: { ip: '1.2.3.4', headers: {} } });
const enquiry = { name: 'Sam Buyer', email: 'sam.buyer@example.com', subject: 'Eggs', message: 'Do you deliver to Kericho?', category: 'general' };
const application = { jobId: 'j1', name: 'Jane Applicant', phone: '0712 345 678', email: 'jane.applicant@example.com', consent: true };
const by = (sent, type) => sent.find(m => m.type === type);

(async () => {
  // Contact email set.
  let s = setup('info@kenokipfarm.co.ke');
  await s.t.submitContact.run(visitor(enquiry));
  ok(by(s.sent, 'contact-alert').to === 'info@kenokipfarm.co.ke', 'the new-enquiry alert goes to the farm contact email');
  ok(by(s.sent, 'contact-alert').replyTo === 'sam.buyer@example.com', 'replying to the enquiry alert goes to the enquirer');
  ok(by(s.sent, 'contact-ack').to === 'sam.buyer@example.com' && by(s.sent, 'contact-ack').replyTo === 'info@kenokipfarm.co.ke', '"We received your message" has Reply-To: the farm contact email');
  await s.t.submitApplication.run(visitor(application));
  ok(by(s.sent, 'application-alert').to === 'info@kenokipfarm.co.ke', 'the new-application alert goes to the farm contact email');
  ok(by(s.sent, 'application-alert').replyTo === 'jane.applicant@example.com', 'replying to the application alert goes to the applicant');
  ok(by(s.sent, 'application-received').replyTo === 'info@kenokipfarm.co.ke', '"Application received" has Reply-To: the farm contact email');
  await s.t.setApplicationStatus.run(owner({ id: 'a1', status: 'shortlisted', notify: true, message: 'We would like to meet you.' }));
  ok(by(s.sent, 'application-status').replyTo === 'info@kenokipfarm.co.ke', 'application status emails have Reply-To: the farm contact email');
  await s.t.replyContact.run(owner({ id: 'm1', message: 'Yes, we deliver on Fridays.' }));
  ok(by(s.sent, 'contact-reply').to === 'sam.buyer@example.com' && by(s.sent, 'contact-reply').replyTo === 'info@kenokipfarm.co.ke', 'replies to customers have Reply-To: the farm contact email');

  // Not set, empty or invalid: everything behaves exactly as before.
  for (const [label, v] of [['not set', undefined], ['empty', ''], ['invalid', 'not-an-email'], ['missing domain', 'info@']]) {
    s = setup(v);
    await s.t.submitContact.run(visitor(enquiry));
    await s.t.submitApplication.run(visitor(application));
    ok(by(s.sent, 'contact-alert').to === GMAIL && by(s.sent, 'application-alert').to === GMAIL, 'contact email ' + label + ': alerts fall back to the sending mailbox');
    ok(by(s.sent, 'contact-alert').replyTo === 'sam.buyer@example.com', 'contact email ' + label + ': the enquirer is still Reply-To on the alert');
    ok(by(s.sent, 'contact-ack').replyTo === undefined && by(s.sent, 'application-received').replyTo === undefined, 'contact email ' + label + ': no Reply-To added (mailer falls back to the sending mailbox)');
  }

  // The helper: validation, caching, refresh on save.
  s = setup('  info@kenokipfarm.co.ke ');
  ok(await s.x.farmContactEmail() === 'info@kenokipfarm.co.ke', 'farmContactEmail trims and validates the saved address');
  s.db.store.set('meta/contactInfo', { email: 'other@kenokipfarm.co.ke' });
  ok(await s.x.farmContactEmail() === 'info@kenokipfarm.co.ke', 'farmContactEmail is cached (no database read on every email)');
  await s.t.saveContactInfo.run(owner({ email: 'enquiries@kenokipfarm.co.ke', phone: '0706 801820' }));
  ok(await s.x.farmContactEmail() === 'enquiries@kenokipfarm.co.ke', 'saving Contact details takes effect at once');
})().catch(e => { console.log('FAIL crashed ' + (e && e.stack)); process.exitCode = 1; });
