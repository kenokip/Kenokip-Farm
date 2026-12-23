// Careers & Contact Us. Visitors (signed in or not) can see open jobs, apply
// (with an optional CV) and send the farm a message. Everything they send
// goes through these functions: applications, CVs and messages are stored
// where only the administrator and co-administrator can read them (see
// firestore.rules / storage.rules — CVs live in Storage under
// applications/, which no browser can read; the app fetches one through
// getApplicationCv). Every submission is rate-limited and has a hidden
// "website" field that people never fill in but spam bots do.
'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const { sendUrgentPush } = require('./push');

const JOB_TYPES = ['full-time', 'part-time', 'casual', 'contract', 'internship', 'attachment'];
const APP_STATUSES = ['new', 'reviewing', 'shortlisted', 'interview', 'offered', 'hired', 'rejected', 'withdrawn'];
const APP_STATUS_LABEL = { new: 'Received', reviewing: 'Under review', shortlisted: 'Shortlisted', interview: 'Invited for interview', offered: 'Offered the job', hired: 'Hired', rejected: 'Not successful this time', withdrawn: 'Withdrawn' };
const CONTACT_CATS = { general: 'General enquiry', eggs: 'Buying eggs', chicks: 'Buying chicks / birds', milk: 'Milk & dairy', animals: 'Buying animals', visit: 'Farm visit', partnership: 'Partnership / supply', job: 'Jobs', other: 'Other' };
const MSG_STATUSES = ['new', 'read', 'replied', 'closed'];
const CV_TYPES = {
  'application/pdf': 'pdf', 'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'image/jpeg': 'jpg', 'image/png': 'png',
};
const CV_MAX = 3 * 1024 * 1024;

function str(v, max) { return String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max || 120); }
function text(v, max) { return String(v == null ? '' : v).replace(/\u0000/g, '').replace(/\r\n/g, '\n').trim().slice(0, max || 2000); }
function isoDate(v) { const s = String(v || ''); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; }
function nairobiToday() { return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10); }
function validEmail(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 120; }
function cleanPhone(p) {
  const d = String(p || '').replace(/[^\d+]/g, '');
  if (/^(\+?254|0)?[17]\d{8}$/.test(d)) return '0' + d.replace(/^\+?254|^0/, '');
  return d.length >= 7 && d.length <= 15 ? d : null;
}

module.exports = function (admin, db, platform) {
  const { audit, allow, mailer, mailCreds, MAIL_SECRETS, requireAdminLevel, requireOwner } = platform;
  const jobs = db.collection('jobs'), apps = db.collection('applications'), msgs = db.collection('contactMessages');

  function ipOf(request) { return (request.rawRequest && (request.rawRequest.ip || request.rawRequest.headers['x-forwarded-for'])) || 'unknown'; }
  async function nextRef(kind, prefix) {
    const ref = db.collection('meta').doc('counters');
    return db.runTransaction(async function (tx) {
      const s = await tx.get(ref);
      const n = (s.exists ? (s.data()[kind] || 0) : 0) + 1;
      tx.set(ref, { [kind]: n }, { merge: true });
      return prefix + String(n).padStart(4, '0');
    });
  }
  async function appUrl(section) {
    try { const s = await db.collection('meta').doc('payrollSettings').get(); const u = s.exists && s.data().appUrl; if (u) return u.replace(/\/?$/, '/') + '?go=' + section; } catch (e) {}
    return 'https://kenokipfarm.netlify.app/?go=' + section;
  }
  // The farm's public contact email (Settings → Contact details,
  // meta/contactInfo.email). Enquiry and application alerts go there, and
  // it is the Reply-To on emails to customers and applicants. Cached for a
  // minute; null when not set or not valid (callers then fall back to the
  // sending mailbox, as before).
  let contactEmailCache = null, contactEmailAt = 0;
  async function farmContactEmail() {
    if (Date.now() - contactEmailAt < 60 * 1000) return contactEmailCache;
    let e = null;
    try { const s = await db.collection('meta').doc('contactInfo').get(); const v = s.exists ? String(s.data().email || '').trim() : ''; if (v && validEmail(v)) e = v; } catch (er) {}
    contactEmailCache = e; contactEmailAt = Date.now();
    return e;
  }
  // Adds Reply-To: the farm contact email (if set) to a customer/applicant email.
  async function withFarmReplyTo(tpl) { const r = await farmContactEmail(); return r ? Object.assign({}, tpl, { replyTo: r }) : tpl; }
  async function contactPhone() {
    try { const s = await db.collection('meta').doc('contactInfo').get(); return (s.exists && s.data().phone) || '0706 801820'; } catch (e) { return '0706 801820'; }
  }
  // Owner and co-administrator: in-app notice + phone alert.
  async function tellManagers(title, body, link) {
    try {
      const snap = await db.collection('users').where('role', 'in', ['administrator', 'coadmin']).get();
      const uids = snap.docs.map(function (d) { return d.id; });
      const batch = db.batch();
      uids.forEach(function (u) { batch.set(db.collection('notifications').doc(), { uid: u, title, body: String(body).slice(0, 300), kind: link, link, atMs: Date.now(), read: false }); });
      if (uids.length) await batch.commit();
      await sendUrgentPush(admin, db, uids, title, body, { urgency: 'normal', kind: link });
    } catch (e) { logger.error('tellManagers failed', e); }
  }
  function guardSpam(d) {
    if (d.website) throw new HttpsError('invalid-argument', 'Could not send. Please try again.');
    if (d.startedAtMs && Date.now() - Number(d.startedAtMs) < 3000) throw new HttpsError('invalid-argument', 'That was very quick — please check the form and send again.');
  }

  // ---- Jobs (owner / co-admin) ------------------------------------------------
  const saveJob = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const d = request.data || {};
    const title = str(d.title, 80);
    if (title.length < 3) throw new HttpsError('invalid-argument', 'Enter the job title.');
    const rec = {
      title, department: str(d.department, 60), type: JOB_TYPES.indexOf(d.type) !== -1 ? d.type : 'full-time',
      location: str(d.location, 80) || 'Marumbasi, Kericho County', salary: str(d.salary, 80), openings: Math.max(1, Math.min(50, Math.round(Number(d.openings) || 1))),
      summary: text(d.summary, 300), description: text(d.description, 4000), requirements: text(d.requirements, 3000), benefits: text(d.benefits, 2000),
      deadline: isoDate(d.deadline), status: d.status === 'closed' ? 'closed' : 'open', askCv: d.askCv !== false,
      updatedAtMs: Date.now(), updatedBy: auth.uid,
    };
    let id = str(d.id, 64);
    if (id) {
      const ex = await jobs.doc(id).get();
      if (!ex.exists) throw new HttpsError('not-found', 'That job no longer exists.');
      await jobs.doc(id).set(rec, { merge: true });
    } else {
      rec.createdAtMs = Date.now(); rec.applications = 0;
      id = (await jobs.add(rec)).id;
    }
    await audit(auth, d.id ? 'job-updated' : 'job-posted', title + ' (' + rec.status + ')');
    return { ok: true, id };
  });
  const deleteJob = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const id = str(request.data && request.data.id, 64);
    const s = await jobs.doc(id).get();
    if (!s.exists) return { ok: true };
    await jobs.doc(id).delete(); // applications keep their own copy of the title
    await audit(auth, 'job-deleted', s.data().title);
    return { ok: true };
  });

  // ---- Applications (public) ------------------------------------------------------
  const submitApplication = onCall({ region: 'us-central1', secrets: MAIL_SECRETS, memory: '512MiB' }, async (request) => {
    const d = request.data || {};
    guardSpam(d);
    const ip = ipOf(request);
    if (!(await allow('apply-ip:' + ip, 6, 60 * 60 * 1000))) throw new HttpsError('resource-exhausted', 'Too many applications from this connection. Please try again in an hour.');
    const jobSnap = await jobs.doc(str(d.jobId, 64)).get();
    if (!jobSnap.exists) throw new HttpsError('not-found', 'This job is no longer available.');
    const job = jobSnap.data();
    if (job.status !== 'open' || (job.deadline && job.deadline < nairobiToday())) throw new HttpsError('failed-precondition', 'Applications for this job have closed.');
    const name = str(d.name, 80), phone = cleanPhone(d.phone), email = str(d.email, 120).toLowerCase();
    if (name.length < 3) throw new HttpsError('invalid-argument', 'Enter your full name.');
    if (!phone) throw new HttpsError('invalid-argument', 'Enter a phone number we can reach you on, e.g. 0712 345 678.');
    if (email && !validEmail(email)) throw new HttpsError('invalid-argument', 'That email address doesn\'t look right.');
    if (d.consent !== true) throw new HttpsError('invalid-argument', 'Please agree to Kenokip Farm keeping your details for this application.');
    // Optional CV
    let cv = null, cvBuf = null;
    if (d.cv && d.cv.data) {
      const type = String(d.cv.type || '');
      if (!CV_TYPES[type]) throw new HttpsError('invalid-argument', 'Your CV must be a PDF, Word document or photo (JPG/PNG).');
      cvBuf = Buffer.from(String(d.cv.data), 'base64');
      if (!cvBuf.length || cvBuf.length > CV_MAX) throw new HttpsError('invalid-argument', 'Your CV must be smaller than 3 MB.');
      cv = { name: str(d.cv.name, 100) || ('cv.' + CV_TYPES[type]), type, size: cvBuf.length };
    }
    if (!(await allow('apply-person:' + jobSnap.id + ':' + phone, 1, 30 * 24 * 3600 * 1000))) {
      throw new HttpsError('already-exists', 'You have already applied for this job with this phone number. We will contact you if you are shortlisted.');
    }
    const ref = await nextRef('application', 'KF-APP-');
    const rec = {
      ref, jobId: jobSnap.id, jobTitle: job.title, department: job.department || '', name, phone, email: email || null,
      location: str(d.location, 80), experience: str(d.experience, 40), education: str(d.education, 80), availableFrom: isoDate(d.availableFrom),
      message: text(d.message, 2500), status: 'new', history: [{ status: 'new', atMs: Date.now(), by: 'Applicant' }],
      cv, submittedAtMs: Date.now(), consent: true,
    };
    const docRef = apps.doc();
    if (cvBuf) {
      try {
        const path = 'applications/' + docRef.id + '/cv.' + CV_TYPES[cv.type];
        await admin.storage().bucket().file(path).save(cvBuf, { contentType: cv.type, resumable: false, metadata: { cacheControl: 'private, max-age=0' } });
        rec.cv.path = path;
      } catch (e) { logger.error('CV upload failed', e); rec.cv = null; rec.cvError = 'The CV could not be saved.'; }
    }
    await docRef.set(rec);
    await jobs.doc(jobSnap.id).set({ applications: admin.firestore.FieldValue.increment(1) }, { merge: true }).catch(function () {});
    const creds = mailCreds();
    if (email) await mailer.send(creds, email, await withFarmReplyTo(mailer.templates.applicationReceived({ name: name.split(' ')[0], position: job.title, ref })), 'application-received');
    const alertTo = (await farmContactEmail()) || creds.user;
    if (alertTo) await mailer.send(creds, alertTo, Object.assign(mailer.templates.newApplication({ name, position: job.title, ref, phone, email, hasCv: !!rec.cv, url: await appUrl('careers') }), { replyTo: email || undefined }), 'application-alert');
    await tellManagers('📨 New application: ' + job.title, name + ' applied (' + ref + ').', 'careers');
    return { ok: true, ref };
  });

  const setApplicationStatus = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const auth = requireAdminLevel(request);
    const d = request.data || {};
    const ref = apps.doc(str(d.id, 64));
    const s = await ref.get();
    if (!s.exists) throw new HttpsError('not-found', 'That application no longer exists.');
    const a = s.data();
    const status = APP_STATUSES.indexOf(d.status) !== -1 ? d.status : a.status;
    const note = text(d.note, 1000), message = text(d.message, 2000);
    const by = (await db.collection('users').doc(auth.uid).get()).data() || {};
    const entry = { status, atMs: Date.now(), by: by.name || auth.token.email || 'Admin' };
    if (note) entry.note = note;
    let email = null;
    if (d.notify && a.email) {
      email = await mailer.send(mailCreds(), a.email, await withFarmReplyTo(mailer.templates.applicationStatus({ name: a.name.split(' ')[0], position: a.jobTitle, ref: a.ref, status: APP_STATUS_LABEL[status], message })), 'application-status');
      entry.emailed = email.status; if (message) entry.message = message;
    }
    await ref.set({ status, history: (a.history || []).concat([entry]).slice(-50), updatedAtMs: Date.now(), rating: d.rating != null ? Math.max(0, Math.min(5, Math.round(Number(d.rating) || 0))) : (a.rating || 0) }, { merge: true });
    await audit(auth, 'application-status', a.ref + ' · ' + a.name + ' → ' + APP_STATUS_LABEL[status] + (email ? ' (email ' + email.status + ')' : ''));
    return { ok: true, email: email ? email.status : null };
  });

  const getApplicationCv = onCall({ region: 'us-central1', memory: '512MiB' }, async (request) => {
    const auth = requireAdminLevel(request);
    const s = await apps.doc(str(request.data && request.data.id, 64)).get();
    if (!s.exists || !s.data().cv || !s.data().cv.path) throw new HttpsError('not-found', 'No CV for this application.');
    const a = s.data();
    const [buf] = await admin.storage().bucket().file(a.cv.path).download();
    await audit(auth, 'cv-opened', a.ref + ' · ' + a.name);
    return { name: a.cv.name, type: a.cv.type, data: buf.toString('base64') };
  });

  const deleteApplication = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireOwner(request);
    const ref = apps.doc(str(request.data && request.data.id, 64));
    const s = await ref.get();
    if (!s.exists) return { ok: true };
    const a = s.data();
    if (a.cv && a.cv.path) await admin.storage().bucket().file(a.cv.path).delete().catch(function () {});
    await ref.delete();
    await audit(auth, 'application-deleted', a.ref + ' · ' + a.name);
    return { ok: true };
  });

  // ---- Contact us ---------------------------------------------------------------
  const submitContact = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const d = request.data || {};
    guardSpam(d);
    const ip = ipOf(request);
    if (!(await allow('contact-ip:' + ip, 5, 60 * 60 * 1000))) throw new HttpsError('resource-exhausted', 'Too many messages from this connection. Please try again later, or call us.');
    const name = str(d.name, 80), phone = d.phone ? cleanPhone(d.phone) : null, email = str(d.email, 120).toLowerCase();
    if (name.length < 2) throw new HttpsError('invalid-argument', 'Enter your name.');
    if (d.phone && !phone) throw new HttpsError('invalid-argument', 'That phone number doesn\'t look right.');
    if (email && !validEmail(email)) throw new HttpsError('invalid-argument', 'That email address doesn\'t look right.');
    if (!phone && !email) throw new HttpsError('invalid-argument', 'Give us a phone number or an email so we can reply.');
    const category = CONTACT_CATS[d.category] ? d.category : 'general';
    const subject = str(d.subject, 120) || CONTACT_CATS[category];
    const message = text(d.message, 3000);
    if (message.length < 5) throw new HttpsError('invalid-argument', 'Write your message.');
    const ref = await nextRef('message', 'KF-MSG-');
    await msgs.add({ ref, name, phone, email: email || null, category, subject, message, status: 'new', replies: [], submittedAtMs: Date.now(), uid: request.auth ? request.auth.uid : null });
    const creds = mailCreds();
    const alertTo = (await farmContactEmail()) || creds.user;
    if (alertTo) await mailer.send(creds, alertTo, Object.assign(mailer.templates.contactReceived({ name, contact: [phone, email].filter(Boolean).join(' · '), category: CONTACT_CATS[category], subject, message, ref, url: await appUrl('contact') }), { replyTo: email || undefined }), 'contact-alert');
    if (email) await mailer.send(creds, email, await withFarmReplyTo(mailer.templates.contactAck({ name: name.split(' ')[0], subject, ref, phone: await contactPhone() })), 'contact-ack');
    await tellManagers('✉️ New message: ' + subject, name + ' — ' + message.slice(0, 120), 'contact');
    return { ok: true, ref };
  });

  const replyContact = onCall({ region: 'us-central1', secrets: MAIL_SECRETS }, async (request) => {
    const auth = requireAdminLevel(request);
    const d = request.data || {};
    const ref = msgs.doc(str(d.id, 64));
    const s = await ref.get();
    if (!s.exists) throw new HttpsError('not-found', 'That message no longer exists.');
    const m = s.data();
    if (!m.email) throw new HttpsError('failed-precondition', 'This person left no email — call or WhatsApp them on ' + (m.phone || 'their number') + '.');
    const message = text(d.message, 4000);
    if (message.length < 2) throw new HttpsError('invalid-argument', 'Write your reply.');
    const by = (await db.collection('users').doc(auth.uid).get()).data() || {};
    const r = await mailer.send(mailCreds(), m.email, await withFarmReplyTo(mailer.templates.contactReply({ name: m.name.split(' ')[0], subject: m.subject, message, original: m.message, ref: m.ref, by: (by.name ? by.name + ', ' : '') + 'Kenokip Farm' })), 'contact-reply');
    if (r.status !== 'sent') throw new HttpsError('unavailable', r.error === 'not-configured' ? 'Email is not set up yet (Team → Email delivery).' : 'The email could not be sent: ' + (r.error || 'unknown error'));
    await ref.set({ status: 'replied', replies: (m.replies || []).concat([{ message, atMs: Date.now(), by: by.name || auth.token.email || 'Admin' }]).slice(-30), updatedAtMs: Date.now() }, { merge: true });
    await audit(auth, 'contact-replied', m.ref + ' · ' + m.name);
    return { ok: true };
  });

  const setContactStatus = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const d = request.data || {};
    const ref = msgs.doc(str(d.id, 64));
    const s = await ref.get();
    if (!s.exists) throw new HttpsError('not-found', 'That message no longer exists.');
    if (d.delete === true) {
      requireOwner(request);
      await ref.delete();
      await audit(auth, 'contact-deleted', s.data().ref + ' · ' + s.data().name);
      return { ok: true };
    }
    const status = MSG_STATUSES.indexOf(d.status) !== -1 ? d.status : 'read';
    await ref.set({ status, updatedAtMs: Date.now(), note: d.note != null ? text(d.note, 1000) : (s.data().note || null) }, { merge: true });
    if (status !== 'read') await audit(auth, 'contact-status', s.data().ref + ' → ' + status);
    return { ok: true };
  });

  // Public contact details shown on the Contact us page.
  const saveContactInfo = onCall({ region: 'us-central1' }, async (request) => {
    const auth = requireAdminLevel(request);
    const d = request.data || {};
    const email = str(d.email, 120);
    if (email && !validEmail(email)) throw new HttpsError('invalid-argument', 'That email address doesn\'t look right.');
    const mapUrl = str(d.mapUrl, 300);
    if (mapUrl && !/^https:\/\//.test(mapUrl)) throw new HttpsError('invalid-argument', 'The map link must start with https://');
    const rec = { phone: str(d.phone, 40), whatsapp: str(d.whatsapp, 40), email: email || null, location: str(d.location, 120), directions: text(d.directions, 400),
      hours: text(d.hours, 300), mapUrl: mapUrl || null, careersIntro: text(d.careersIntro, 600), updatedAtMs: Date.now(), updatedBy: auth.uid };
    await db.collection('meta').doc('contactInfo').set(rec, { merge: true });
    contactEmailAt = 0; // pick up the new contact email at once
    await audit(auth, 'contact-info-updated', 'Contact details changed');
    return { ok: true };
  });

  return { triggers: { saveJob, deleteJob, submitApplication, setApplicationStatus, getApplicationCv, deleteApplication, submitContact, replyContact, setContactStatus, saveContactInfo }, _test: { farmContactEmail } };
};
