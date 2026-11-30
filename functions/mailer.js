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
    '<tr><td style="background:' + C.forest + ';padding:20px 32px;font-family:Arial,sans-serif;color:#ffffff;font-size:18px;font-weight:700">' + FARM +
    '<div style="color:' + C.gold + ';font-size:11px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;margin-top:2px">Marumbasi · Kericho County</div></td></tr>' +
    '<tr><td style="padding:26px 32px 8px;font-family:Arial,sans-serif;color:' + C.ink + '"><h1 style="margin:0 0 12px;font-size:20px;color:' + C.forest + '">' + esc(o.title) + '</h1>' +
    '<div style="font-size:15px;line-height:1.55">' + o.bodyHtml + '</div></td></tr>' + btn +
    '<tr><td style="padding:16px 32px 22px;border-top:1px solid #EEE9DA;font-family:Arial,sans-serif;font-size:12px;color:' + C.grey + '">' + (o.footer ? esc(o.footer) + '<br>' : '') +
    FARM + ', Marumbasi, Kericho County, Kenya · 0706 801820</td></tr>' +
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
  // Ready for the next stages (Careers & Contact Us).
  applicationReceived: function (o) {
    return {
      subject: 'We received your application — ' + o.position,
      html: layout({ title: 'Thank you for applying', bodyHtml: p('Dear ' + esc(o.name) + ',') + p('We have received your application for <strong>' + esc(o.position) + '</strong> at Kenokip Farm. We will contact you if you are shortlisted.') + p('Reference: <strong>' + esc(o.ref) + '</strong>') }),
      text: 'We received your application for ' + o.position + '. Reference: ' + o.ref,
    };
  },
  applicationStatus: function (o) {
    return {
      subject: 'Update on your application — ' + o.position,
      html: layout({ title: 'Application update', bodyHtml: p('Dear ' + esc(o.name) + ',') + p('Your application for <strong>' + esc(o.position) + '</strong> is now: <strong>' + esc(o.status) + '</strong>.') + (o.message ? p(esc(o.message)) : '') }),
      text: 'Your application for ' + o.position + ' is now: ' + o.status + (o.message ? '\n' + o.message : ''),
    };
  },
  contactReceived: function (o) {
    return {
      subject: 'New message: ' + o.subject,
      html: layout({ title: 'New message from the website', bodyHtml: p('<strong>' + esc(o.name) + '</strong> (' + esc(o.contact) + ') — ' + esc(o.category)) + p(esc(o.message)) }),
      text: o.name + ' (' + o.contact + '): ' + o.message,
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

  // Sends one email. Returns { status:'sent'|'skipped'|'failed', error? }.
  // Never throws: callers decide what a failure means for them.
  async function send(creds, to, tpl, type) {
    const user = String(creds.user || '').trim();
    const pass = String(creds.pass || '').replace(/\s+/g, '');
    if (!user || !pass) {
      await log({ type, to: maskEmail(to), status: 'skipped', error: 'Gmail is not set up (GMAIL_USER / GMAIL_APP_PASSWORD secrets missing).' });
      return { status: 'skipped', error: 'not-configured' };
    }
    try {
      const nodemailer = require('nodemailer');
      const transport = nodemailer.createTransport({ service: 'gmail', auth: { user, pass } });
      const info = await transport.sendMail({ from: '"' + FARM + '" <' + user + '>', to, subject: tpl.subject, html: tpl.html, text: tpl.text, replyTo: user });
      await log({ type, to: maskEmail(to), status: 'sent', messageId: String(info.messageId || '').slice(0, 120) });
      return { status: 'sent' };
    } catch (e) {
      const msg = String((e && (e.response || e.message)) || e).slice(0, 300);
      logger.error('email send failed', { type, msg });
      await log({ type, to: maskEmail(to), status: 'failed', error: msg });
      return { status: 'failed', error: msg };
    }
  }

  return { send, templates, log, maskEmail };
};
