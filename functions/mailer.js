// Email for Kenokip Farm, sent through the farm's Gmail account with a
// Google "app password" (see SETUP-EMAIL.md). Every send — success, skip or
// failure — is written to the emailLog collection (administrator-level read
// only, see firestore.rules) so delivery problems can be investigated from
// the app instead of guessed at. The Gmail address and app password live in
// Firebase secrets (GMAIL_USER / GMAIL_APP_PASSWORD); they never reach the
// browser.
'use strict';

const logger = require('firebase-functions/logger');

const FARM = 'Kenokip Farm';
// Hosted brand logo for email headers (brand/ folder of the web app).
const APP_URL = 'https://kenokipfarm.netlify.app/';
const LOGO_PATH = 'brand/kenokip-farm-logo-420.png';
const C = { forest: '#1B4332', green: '#2D6A4F', fresh: '#40916C', gold: '#E9B949', cream: '#FBF8EF', ink: '#1F2A24', grey: '#6B7A70' };

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// One branded layout for every email: forest-green header, cream body,
// optional gold button. Inline styles only (email clients ignore <style>).
function layout(o) {
  const btn = o.buttonUrl
    ? '<tr><td style="padding:8px 32px 24px"><a href="' + esc(o.buttonUrl) + '" style="display:inline-block;background:' + C.gold + ';color:' + C.forest + ';font-weight:700;text-decoration:none;padding:12px 22px;border-radius:10px;font-family:Arial,sans-serif;font-size:15px">' + esc(o.buttonText || 'Open') + '</a></td></tr>' +
      '<tr><td style="padding:0 32px 18px;font-family:Arial,sans-serif;font-size:12px;color:' + C.grey + '">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all;color:' + C.green + '">' + esc(o.buttonUrl) + '</span></td></tr>'
    : '';
  return '<!doctype html><html><body style="margin:0;background:' + C.cream + '">' +
    '<span style="display:none;max-height:0;overflow:hidden">' + esc(o.preheader || '') + '</span>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:' + C.cream + ';padding:24px 12px"><tr><td align="center">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #E4E0D2">' +
    '<tr><td style="background:' + C.forest + ';padding:18px 32px 20px;font-family:Arial,sans-serif;color:#ffffff;font-size:18px;font-weight:700">' +
    '<img src="%%LOGOURL%%" width="132" height="102" alt="%%FARM%%" style="display:block;border:0;outline:none;width:132px;height:auto;margin:0 0 8px">%%FARM%%' +
    '<div style="color:' + C.gold + ';font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;margin-top:2px">%%PLACE%%</div></td></tr>' +
    '<tr><td style="padding:26px 32px 8px;font-family:Arial,sans-serif;color:' + C.ink + '"><h1 style="margin:0 0 12px;font-size:20px;color:' + C.forest + '">' + esc(o.title) + '</h1>' +
    '<div style="font-size:15px;line-height:1.55">' + o.bodyHtml + '</div></td></tr>' + btn +
    '<tr><td style="padding:16px 32px 22px;border-top:1px solid #EEE9DA;font-family:Arial,sans-serif;font-size:12px;color:' + C.grey + '">' + (o.footer ? esc(o.footer) + '<br>' : '') +
    '%%FOOT%%</td></tr>' +
    '</table></td></tr></table></body></html>';
}

function p(t) { return '<p style="margin:0 0 12px">' + t + '</p>'; }

// Templates. Each returns { subject, html, text }.
const templates = {
  passwordReset: function (o) {
    return {
      subject: 'Reset your Kenokip Farm password',
      html: layout({
        title: 'Reset your password', preheader: 'Use this link to choose a new password.',
        bodyHtml: p('Hello' + (o.name ? ' ' + esc(o.name) : '') + ',') + p('Someone (hopefully you) asked to reset the password for your Kenokip Farm account <strong>' + esc(o.email) + '</strong>.') +
          p('Tap the button to choose a new password. The link works <strong>once</strong> and expires in about an hour.'),
        buttonText: 'Choose a new password', buttonUrl: o.link,
        footer: 'If you did not ask for this, ignore this email — your password stays the same.',
      }),
      text: 'Reset your Kenokip Farm password: ' + o.link + '\nThe link works once and expires in about an hour. If you did not ask for this, ignore this email.',
    };
  },
  welcome: function (o) {
    return {
      subject: 'Welcome to the Kenokip Farm team',
      html: layout({
        title: 'Welcome to the team' + (o.name ? ', ' + esc(o.name) : ''), preheader: 'Set your password to start using the Kenokip Farm app.',
        bodyHtml: p('An account has been created for you on the Kenokip Farm app' + (o.roleLabel ? ' as <strong>' + esc(o.roleLabel) + '</strong>' : '') + '.') +
          p('Tap the button to choose your own password, then sign in with <strong>' + esc(o.email) + '</strong>.'),
        buttonText: 'Set my password', buttonUrl: o.link,
        footer: 'The link works once. If it has expired, use "Forgot password?" on the sign-in screen.',
      }),
      text: 'Welcome to the Kenokip Farm team. Set your password: ' + o.link,
    };
  },
  test: function (o) {
    return {
      subject: 'Kenokip Farm email test',
      html: layout({ title: 'Email is working', preheader: 'Test from the Kenokip Farm app.', bodyHtml: p('This test was sent from the Kenokip Farm app at ' + esc(o.when) + '. If you can read it, password-reset and team emails will reach people too.') + p('Check that it did not land in Spam.') }),
      text: 'Email is working — test sent ' + o.when,
    };
  },
  notification: function (o) {
    return {
      subject: o.subject || ('Kenokip Farm: ' + o.title),
      html: layout({ title: o.title, preheader: o.body, bodyHtml: p(esc(o.body)), buttonText: o.buttonText, buttonUrl: o.url }),
      text: o.title + '\n' + o.body + (o.url ? '\n' + o.url : ''),
    };
  },
  // Salary paid. No attachment and no public link: the button opens the app,
  // where only the employee (signed in) can see the payslip.
  payslipPaid: function (o) {
    const row = function (k, v) { return v ? '<tr><td style="padding:6px 0;color:' + C.grey + ';font-size:13px">' + k + '</td><td style="padding:6px 0;text-align:right;font-weight:700;font-size:14px">' + esc(v) + '</td></tr>' : ''; };
    const money = 'KSh ' + Number(o.net || 0).toLocaleString('en-KE');
    return {
      subject: 'Your Salary Payslip \u2013 Kenokip Farm',
      html: layout({
        title: 'Your salary has been paid \uD83C\uDF31', preheader: 'Your payslip for ' + o.period + ' is ready in the Kenokip Farm app.',
        bodyHtml: p('Hello ' + esc(o.name || '') + ',') +
          p('Your salary payment for <strong>' + esc(o.period) + '</strong> has been processed successfully.') +
          '<table role="presentation" width="100%" style="border-collapse:collapse;margin:4px 0 14px;border-top:1px solid #EEE9DA;border-bottom:1px solid #EEE9DA">' +
          row('Net salary', money) + row('Payment date', o.date) + row('Payment method', o.method) + row('Reference', o.reference) + '</table>' +
          p('Your payslip is ready in the Kenokip Farm app under <strong>Salary &amp; Benefits</strong>, where you can view, download or print it.') +
          p('Thank you for your hard work, dedication, and contribution to the growth of Kenokip Farm. \uD83C\uDF31\uD83D\uDC13'),
        buttonText: 'View my payslip', buttonUrl: o.url,
        footer: o.appreciation || 'Thank you for being part of Kenokip Farm.',
      }),
      text: 'Hello ' + (o.name || '') + ',\n\nYour salary payment for ' + o.period + ' (' + money + ') has been processed successfully. Your payslip is ready in the Kenokip Farm app under Salary & Benefits: ' + o.url + '\n\nThank you for your hard work, dedication, and contribution to the growth of Kenokip Farm.',
    };
  },
  // Daily / weekly farm summary. o.sections: [{title, rows:[[label, value]]}]
  farmSummary: function (o) {
    const sec = (o.sections || []).map(function (x) {
      return '<tr><td colspan="2" style="padding:14px 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:' + C.green + ';font-weight:700;border-bottom:2px solid ' + C.gold + '">' + esc(x.title) + '</td></tr>' +
        x.rows.map(function (r) { return '<tr><td style="padding:7px 0;border-bottom:1px solid #EEE9DA;font-size:14px">' + esc(r[0]) + '</td><td style="padding:7px 0;border-bottom:1px solid #EEE9DA;font-size:14px;text-align:right;font-weight:700">' + esc(r[1]) + '</td></tr>'; }).join('');
    }).join('');
    const what = o.kind === 'weekly' ? 'Weekly' : 'Daily';
    return {
      subject: what + ' farm summary – ' + o.label + ' – Kenokip Farm',
      html: layout({
        title: what + ' farm summary 🌱', preheader: 'What happened on the farm: ' + o.label,
        bodyHtml: p('Hello' + (o.name ? ' ' + esc(o.name) : '') + ', here is what happened on the farm' + (o.kind === 'weekly' ? ' last week' : ' today') + ' (<strong>' + esc(o.label) + '</strong>).') +
          '<table role="presentation" width="100%" style="border-collapse:collapse;margin:0 0 14px">' + sec + '</table>',
        buttonText: 'Open the farm app', buttonUrl: o.url,
        footer: 'You get this because the farm owner added you to the farm summary (Reports → Email summary).',
      }),
      text: what + ' farm summary — ' + o.label + '\n\n' + (o.sections || []).map(function (x) { return x.title + '\n' + x.rows.map(function (r) { return '  ' + r[0] + ': ' + r[1]; }).join('\n'); }).join('\n\n'),
    };
  },
  // ---- Careers & Contact Us ----
  applicationReceived: function (o) {
    return {
      subject: 'We received your application – ' + o.position,
      html: layout({
        title: 'Thank you for applying 🌱', preheader: 'Your application for ' + o.position + ' has reached Kenokip Farm.',
        bodyHtml: p('Dear ' + esc(o.name) + ',') +
          p('Thank you for your interest in working with Kenokip Farm. We have received your application for <strong>' + esc(o.position) + '</strong>.') +
          p('Your reference number is <strong>' + esc(o.ref) + '</strong>. Please quote it if you contact us about this application.') +
          p('We review every application carefully and will contact shortlisted candidates by phone or email.'),
        footer: 'You are receiving this because you applied for a job at Kenokip Farm.',
      }),
      text: 'Dear ' + o.name + ',\nWe have received your application for ' + o.position + '. Reference: ' + o.ref + '. We will contact shortlisted candidates.',
    };
  },
  applicationStatus: function (o) {
    return {
      subject: 'Update on your application – ' + o.position,
      html: layout({
        title: 'Application update', preheader: 'An update on your application for ' + o.position + '.',
        bodyHtml: p('Dear ' + esc(o.name) + ',') +
          p('Your application for <strong>' + esc(o.position) + '</strong> (ref ' + esc(o.ref) + ') is now: <strong>' + esc(o.status) + '</strong>.') +
          (o.message ? '<div style="margin:0 0 12px;padding:12px 14px;border-left:3px solid ' + C.gold + ';background:' + C.cream + ';white-space:pre-wrap">' + esc(o.message) + '</div>' : '') +
          p('Thank you for your interest in Kenokip Farm.'),
      }),
      text: 'Your application for ' + o.position + ' (ref ' + o.ref + ') is now: ' + o.status + (o.message ? '\n\n' + o.message : ''),
    };
  },
  newApplication: function (o) {
    return {
      subject: 'New job application: ' + o.position + ' – ' + o.name,
      html: layout({ title: 'New job application', preheader: o.name + ' applied for ' + o.position,
        bodyHtml: p('<strong>' + esc(o.name) + '</strong> applied for <strong>' + esc(o.position) + '</strong> (ref ' + esc(o.ref) + ').') +
          p('Phone: ' + esc(o.phone || '—') + (o.email ? '<br>Email: ' + esc(o.email) : '') + (o.hasCv ? '<br>CV attached in the app.' : '')) +
          p('Open the app → Careers → Applications to review it.'),
        buttonText: 'Open applications', buttonUrl: o.url }),
      text: o.name + ' applied for ' + o.position + ' (ref ' + o.ref + '). Phone ' + (o.phone || '-') + '. Open the app: ' + o.url,
    };
  },
  contactReceived: function (o) {
    return {
      subject: 'New message: ' + o.subject + ' (' + o.category + ')',
      html: layout({ title: 'New message from the website', preheader: o.name + ': ' + o.subject,
        bodyHtml: p('<strong>' + esc(o.name) + '</strong> · ' + esc(o.contact) + ' · ' + esc(o.category) + ' · ref ' + esc(o.ref)) +
          p('<strong>' + esc(o.subject) + '</strong>') +
          '<div style="margin:0 0 12px;padding:12px 14px;border-left:3px solid ' + C.gold + ';background:' + C.cream + ';white-space:pre-wrap">' + esc(o.message) + '</div>' +
          p('Reply from the app → Contact us → Messages.'),
        buttonText: 'Open messages', buttonUrl: o.url }),
      text: o.name + ' (' + o.contact + ') — ' + o.category + '\n' + o.subject + '\n\n' + o.message,
    };
  },
  contactAck: function (o) {
    return {
      subject: 'We received your message – Kenokip Farm',
      html: layout({ title: 'Thank you for contacting us 🌱', preheader: 'We have received your message and will get back to you soon.',
        bodyHtml: p('Dear ' + esc(o.name) + ',') + p('Thank you for reaching out to Kenokip Farm. We have received your message about <strong>' + esc(o.subject) + '</strong> and will get back to you as soon as we can.') +
          p('Your reference number is <strong>' + esc(o.ref) + '</strong>.') + p('For anything urgent, call or WhatsApp us on <strong>' + esc(o.phone || '0706 801820') + '</strong>.') }),
      text: 'Thank you for contacting Kenokip Farm. We received your message (' + o.subject + '). Reference ' + o.ref + '.',
    };
  },
  contactReply: function (o) {
    return {
      subject: 'Re: ' + o.subject + ' – Kenokip Farm',
      html: layout({ title: 'Reply from Kenokip Farm', preheader: String(o.message).slice(0, 90),
        bodyHtml: p('Dear ' + esc(o.name) + ',') +
          '<div style="margin:0 0 14px;white-space:pre-wrap">' + esc(o.message) + '</div>' +
          p('Kind regards,<br>' + esc(o.by || 'Kenokip Farm')) +
          '<div style="margin-top:14px;padding-top:10px;border-top:1px solid #EEE9DA;font-size:12px;color:' + C.grey + '">Your message (ref ' + esc(o.ref) + '):<br><span style="white-space:pre-wrap">' + esc(String(o.original || '').slice(0, 600)) + '</span></div>',
        footer: 'You can reply to this email directly.' }),
      text: 'Dear ' + o.name + ',\n\n' + o.message + '\n\nKind regards,\n' + (o.by || 'Kenokip Farm'),
    };
  },
};

function maskEmail(e) {
  const s = String(e || '');
  const at = s.indexOf('@');
  if (at < 1) return s ? '***' : '';
  return s.slice(0, Math.min(2, at)) + '***' + s.slice(at);
}

module.exports = function (admin, db) {
  async function log(entry) {
    try {
      await db.collection('emailLog').add(Object.assign({ atMs: Date.now() }, entry));
    } catch (e) { logger.error('emailLog write failed', e); }
  }

  // Farm name and contacts for the email header/footer come from Farm
  // Settings (meta/farmProfile), cached for 5 minutes.
  let brand = null, brandAt = 0;
  async function brandInfo() {
    if (brand && Date.now() - brandAt < 5 * 60 * 1000) return brand;
    const b = { name: FARM, place: 'Marumbasi · Kericho County', foot: FARM + ', Marumbasi, Kericho County, Kenya · 0706 801820', logoUrl: APP_URL + LOGO_PATH };
    try { const ps = await db.collection('meta').doc('payrollSettings').get(); const u = ps.exists && ps.data().appUrl; if (u && /^https:\/\//.test(u)) b.logoUrl = u.replace(/\/?$/, '/') + LOGO_PATH; } catch (e) {}
    try {
      const s = await db.collection('meta').doc('farmProfile').get();
      if (s.exists) {
        const d = s.data();
        b.name = d.name || FARM;
        b.place = d.location || b.place;
        b.foot = [b.name, d.location || 'Marumbasi, Kericho County, Kenya', d.phone || '0706 801820'].filter(Boolean).join(' · ');
      }
    } catch (e) {}
    brand = b; brandAt = Date.now();
    return b;
  }
  function brandHtml(html, b) { return String(html || '').split('%%LOGOURL%%').join(esc(b.logoUrl)).split('%%FARM%%').join(esc(b.name)).split('%%PLACE%%').join(esc(b.place)).split('%%FOOT%%').join(esc(b.foot)); }

  // Sender identity (Settings → Automated reports & email): display name,
  // From address, Reply-To and, for a mailbox that is not Gmail, the SMTP
  // server. None of it is secret; the login and password stay in Firebase
  // secrets (GMAIL_USER / GMAIL_APP_PASSWORD — for a non-Gmail mailbox these
  // hold that mailbox's own login). Cached for 1 minute.
  let ident = null, identAt = 0;
  async function identity() {
    if (ident && Date.now() - identAt < 60 * 1000) return ident;
    let d = {};
    try { const s = await db.collection('meta').doc('reportSettings').get(); if (s.exists) d = s.data(); } catch (e) {}
    ident = Object.assign({}, require('./reportCore').withDefaults(d).identity, { saved: !!d.updatedAtMs }); identAt = Date.now();
    return ident;
  }
  function transportFor(creds, id) {
    const nodemailer = require('nodemailer');
    const user = String(creds.user || '').trim(), pass = String(creds.pass || '').replace(/\s+/g, '');
    if (id.smtpHost) return nodemailer.createTransport({ host: id.smtpHost, port: id.smtpPort, secure: id.smtpPort === 465, requireTLS: id.smtpPort !== 465, auth: { user, pass } });
    return nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
  }

  // Sends one email. Returns { status:'sent'|'skipped'|'failed', error?,
  // accepted?, response? }. 'sent' means the mail server ACCEPTED it for
  // delivery — SMTP does not report final delivery or later bounces; those
  // come back to the sender mailbox. Never throws.
  async function send(creds, to, tpl, type, opts) {
    opts = opts || {};
    const user = String(creds.user || '').trim();
    const pass = String(creds.pass || '').replace(/\s+/g, '');
    if (!user || !pass) {
      await log({ type, to: maskEmail(to), status: 'skipped', error: 'Email is not set up (GMAIL_USER / GMAIL_APP_PASSWORD secrets missing).' });
      return { status: 'skipped', error: 'not-configured' };
    }
    try {
      const b = await brandInfo(), id = await identity();
      // Until the owner saves Automated reports settings, emails keep going
      // out exactly as before (from the signed-in mailbox), so nothing
      // changes for anyone during the change-over.
      const fromAddr = (id.saved && id.senderEmail) || user;
      const info = await transportFor(creds, id).sendMail({
        from: '"' + (id.senderName || b.name).replace(/["<>]/g, '') + '" <' + fromAddr + '>', to, subject: tpl.subject, html: brandHtml(tpl.html, b), text: tpl.text,
        replyTo: tpl.replyTo || (id.saved && id.replyTo) || fromAddr, attachments: tpl.attachments || undefined,
        envelope: { from: user, to },
        headers: opts.headers || undefined,
      });
      const accepted = (info.accepted || []).map(String), rejected = (info.rejected || []).map(String);
      const ok = accepted.length > 0 && !rejected.length;
      const response = String(info.response || '').slice(0, 160);
      await log({ type, to: maskEmail(to), status: ok ? 'sent' : 'failed', accepted: ok, messageId: String(info.messageId || '').slice(0, 120), response, from: maskEmail(fromAddr), fromMismatch: fromAddr.toLowerCase() !== user.toLowerCase() || undefined, error: ok ? undefined : 'The mail server refused the recipient.' });
      return ok ? { status: 'sent', accepted: true, response, messageId: info.messageId } : { status: 'failed', error: 'The mail server refused the recipient.', response };
    } catch (e) {
      const msg = String((e && (e.response || e.message)) || e).slice(0, 300);
      logger.error('email send failed', { type, msg });
      await log({ type, to: maskEmail(to), status: 'failed', error: msg });
      return { status: 'failed', error: msg };
    }
  }

  // Checks the login against the mail server without sending anything.
  async function verifyAccount(creds) {
    const user = String(creds.user || '').trim(), pass = String(creds.pass || '').replace(/\s+/g, '');
    const id = await identity();
    const out = { configured: !!(user && pass), provider: id.smtpHost ? 'SMTP (' + id.smtpHost + ':' + id.smtpPort + ')' : 'Gmail / Google Workspace', account: maskEmail(user), sender: id.senderEmail, senderMatchesAccount: !!user && id.senderEmail.toLowerCase() === user.toLowerCase() };
    if (!out.configured) return Object.assign(out, { ok: false, error: 'Login secrets are not set.' });
    try { await transportFor(creds, id).verify(); out.ok = true; } catch (e) { out.ok = false; out.error = String((e && (e.response || e.message)) || e).slice(0, 200); }
    return out;
  }

  return { send, templates, log, maskEmail, brandInfo, brandHtml, identity, verifyAccount, resetIdentityCache: function () { ident = null; } };
};
