// Kenokip Farm — M-Pesa backend (Cloud Functions for Firebase)
//
// This is the only piece that's allowed to hold real Safaricom API
// credentials (as Secret Manager secrets, never in this file or the repo).
// The static app (index.html) never touches them — it only ever calls the
// callable function below, and Safaricom calls the two webhook endpoints.
//
// Flow 1 — owner taps "Add via M-Pesa" in the app:
//   app -> initiateDeposit (this file) -> Safaricom STK Push -> a normal
//   Safaricom "enter M-Pesa PIN" screen appears ON THE PHONE, not in the app
//   -> Safaricom calls mpesaStkCallback with the result -> we write the
//   transaction to Firestore -> the app's existing real-time listener picks
//   it up and the balance updates itself.
//
// Flow 2 — someone else pays the till directly from their own phone:
//   Safaricom calls c2bConfirmation automatically -> we write the
//   transaction -> same real-time update in the app.

// 2-step sign-in gate: must run before anything else loads onCall, so every
// callable function checks it — see mfaGate.js.
require('./mfaGate').install();
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const { stkPush, buildSecurityCredential, b2cSend, b2bPayBill, accountBalanceQuery, transactionStatusQuery, dynamicQR } = require('./daraja');
const { initiateSendMoney, getBankCodes, createCheckout } = require('./intasend');
const { timingSafeStringEqual } = require('./cryptoHelpers');

admin.initializeApp();
const db = admin.firestore();

// Accounts, roles, Finance approvals, and access logging — see roles.js.
Object.assign(exports, require('./roles')(admin, db));

// Lockout + alerting for repeated failed Finance portal attempts, plus
// fingerprint/Face + PIN unlock — see financeGuard.js. Built before
// security.js so its lockout helpers can be wired into the existing
// password + authenticator-code unlock too (one shared 3-strikes rule,
// whichever method someone gets wrong).
const financeGuard = require('./financeGuard')(admin, db);
Object.assign(exports, financeGuard.triggers);

// Authenticator-app (2FA) enrollment + verification — see security.js.
// verifyTotpForUid is used directly below, inside initiateWithdrawal, not
// just as the callable verifyTotpCode export.
const mfaHooks = {};
const security = require('./security')(admin, db, financeGuard.helpers, mfaHooks);
Object.assign(exports, security.triggers);

// Receipt signing + verification — see receipts.js and SETUP-RECEIPTS.md.
const RECEIPT_SIGNING_SECRET = defineSecret('RECEIPT_SIGNING_SECRET');
const receipts = require('./receipts')(admin, db, RECEIPT_SIGNING_SECRET);
Object.assign(exports, receipts.triggers);

// Weekly digest push (eggs/income/expenses totals) — see digest.js.
Object.assign(exports, require('./digest')(admin, db));

// Dates of birth — dedicated Birthday PIN, self/administrator-set DOBs kept
// out of the broadly-readable users/{uid} doc, and the daily birthday
// reminder — see privacyGuard.js.
Object.assign(exports, require('./privacyGuard')(admin, db).triggers);

// Poultry-house sensor box (ESP32) — readings in, alerts out, lighting
// schedule back to the box — see sensors.js and SETUP-SENSORS.md.
// Platform stage 1: password reset + email log, team invites, permissions
// (Technician / sensor access), audit log, public farm snapshot.
const platform = require('./platform')(admin, db);
Object.assign(exports, platform.triggers);
Object.assign(exports, require('./sensors')(admin, db, platform.helpers).triggers);
// Salaries & Payroll (stage 2).
const payrollMod = require('./payroll')(admin, db, platform.helpers);
Object.assign(exports, require('./careers')(admin, db, platform.helpers).triggers);
Object.assign(exports, require('./notices')(admin, db, platform.helpers).triggers);
Object.assign(exports, require('./reports')(admin, db, platform.helpers).triggers);
const farmSettings = require('./farmsettings')(admin, db, platform.helpers);
Object.assign(exports, farmSettings.triggers);
// Full restore from a backup (every collection, never deletes) — see restore.js.
Object.assign(exports, require('./restore')(admin, db, platform.helpers, farmSettings, security).triggers);
Object.assign(exports, payrollMod.triggers);

// Team recognition ("Kudos") — congratulations + an optional reward note,
// to one team member or everyone at once — see kudos.js.
Object.assign(exports, require('./kudos')(admin, db).triggers);
// Employee features: leave and duty notifications — see hr.js.
Object.assign(exports, require('./hr')(admin, db).triggers);
// Employee directory: profiles, departments, private contacts, history — see staffdir.js.
Object.assign(exports, require('./staffdir')(admin, db, platform.helpers).triggers);
// Server-side change log: who changed the farm record, money and HR
// records, and a copy of anything removed — see audit.js.
Object.assign(exports, require('./audit')(admin, db).triggers);
// 2-step sign-in: policy, codes, recovery codes — see mfa.js and mfaGate.js.
const mfa = require('./mfa')(admin, db, platform.helpers, security);
mfaHooks.afterEnroll = mfa.addVerifiedSession;
Object.assign(exports, mfa.triggers);
// Account security: confirming sensitive actions, security events and
// alerts, failed sign-in reports, new devices, locking an account — see
// accountsec.js.
Object.assign(exports, require('./accountsec')(admin, db, platform.helpers, security, mfa).triggers);

// Staff ID badges: staff numbers, printed QR codes and the public check — see badges.js.
Object.assign(exports, require('./badges')(admin, db).triggers);

const MPESA_CONSUMER_KEY = defineSecret('MPESA_CONSUMER_KEY');
const MPESA_CONSUMER_SECRET = defineSecret('MPESA_CONSUMER_SECRET');
const MPESA_SHORTCODE = defineSecret('MPESA_SHORTCODE');
const MPESA_PASSKEY = defineSecret('MPESA_PASSKEY');
const MPESA_ENV = defineSecret('MPESA_ENV'); // "sandbox" or "production"
const MPESA_CALLBACK_BASE_URL = defineSecret('MPESA_CALLBACK_BASE_URL'); // e.g. https://us-central1-kenokip-farm.cloudfunctions.net
const MPESA_ACCOUNT_TYPE = defineSecret('MPESA_ACCOUNT_TYPE'); // "till" (Buy Goods) or "paybill"
// Only needed for a Till that was issued under an "Agent" structure — an
// agent/organization shortcode (MPESA_SHORTCODE) with one or more actual
// Till/Store numbers registered under it. In that setup, MPESA_SHORTCODE
// is the "Agent number" Safaricom authenticates API calls against, while
// this is the "Store number" the money should actually land in and the
// one customers see when they pay. Leave unset for an ordinary Till/
// Paybill with no separate agent/store split — everything just uses
// MPESA_SHORTCODE for both, as before.
const MPESA_STORE_NUMBER = defineSecret('MPESA_STORE_NUMBER');
// A shared secret embedded as `?key=...` in every M-Pesa webhook URL below,
// so a stranger who finds or guesses this Cloud Function's public URL
// (project IDs aren't secret — this one's visible in the app's own Firebase
// config) can't feed it a fake "payment received" and pollute Finance/
// Income. See SETUP-SECURITY.md for the one-time setup this needs. Until it
// is set, every callback is refused (403) and no M-Pesa request that would
// need a callback is started — so money never moves without being recorded,
// and nobody can post a fake "payment received".
const MPESA_WEBHOOK_SECRET = defineSecret('MPESA_WEBHOOK_SECRET');

// B2C ("send money out") credentials — separate from the collections
// secrets above, and only usable once Safaricom has approved B2C for your
// shortcode specifically. See SETUP-B2C.md before setting these.
const MPESA_INITIATOR_NAME = defineSecret('MPESA_INITIATOR_NAME');
const MPESA_INITIATOR_PASSWORD = defineSecret('MPESA_INITIATOR_PASSWORD');
const MPESA_B2C_CERT = defineSecret('MPESA_B2C_CERT'); // the Safaricom public certificate for your environment, as PEM text
// An alternative to MPESA_B2C_CERT + MPESA_INITIATOR_PASSWORD: some Org
// Portal accounts expose a "Generate Security Credential Value" tool that
// does the certificate encryption step for you and hands back the already-
// encrypted result. Since RSA encryption of the same password comes out
// different (but equally valid) every time, a single value generated this
// way keeps working indefinitely — it only needs regenerating (via that
// same portal tool) if the operator's password is ever changed. When this
// is set, it's used as-is and MPESA_B2C_CERT isn't needed at all.
const MPESA_SECURITY_CREDENTIAL = defineSecret('MPESA_SECURITY_CREDENTIAL');

// Payout account — separate from everything above. Kenokip Farm receives
// deposits on a Till (MPESA_SHORTCODE/MPESA_CONSUMER_KEY/SECRET above) but
// sends money out from a different account, Paybill 1307475. Safaricom ties
// a Daraja app's Consumer Key/Secret, and an Initiator's B2C rights, to one
// specific shortcode each — there's no way to authenticate a payout against
// a shortcode your credentials aren't actually issued for (same "Bad
// Request - Kindly use your own ShortCode" rule daraja.js already notes for
// C2B registration). So collecting on one shortcode and paying out from
// another needs a second, fully independent credential set, not just a
// second value for MPESA_SHORTCODE.
// MPESA_INITIATOR_NAME / MPESA_INITIATOR_PASSWORD / MPESA_B2C_CERT /
// MPESA_SECURITY_CREDENTIAL above are the Paybill's Initiator identity —
// created via the Paybill's own Org Portal, not the Till's.
const MPESA_PAYOUT_CONSUMER_KEY = defineSecret('MPESA_PAYOUT_CONSUMER_KEY');
const MPESA_PAYOUT_CONSUMER_SECRET = defineSecret('MPESA_PAYOUT_CONSUMER_SECRET');
const MPESA_PAYOUT_SHORTCODE = defineSecret('MPESA_PAYOUT_SHORTCODE'); // Kenokip Farm's Paybill: 1307475
// Only needed if the Paybill ALSO sends its own STK Push prompts (see
// initiateDeposit's `account` branch below) — a completely separate
// passkey from MPESA_PASSKEY (the Till's), since STK's password is built
// from shortcode+passkey+timestamp and Safaricom issues one passkey per
// shortcode/app, same as everything else here. Not needed at all for B2C/
// Balance/Status — those don't use a passkey.
const MPESA_PAYOUT_PASSKEY = defineSecret('MPESA_PAYOUT_PASSKEY');

// IntaSend — a second payout rail alongside the M-Pesa B2C secrets above,
// for sending to a recipient's actual bank account (PesaLink) rather than
// their phone. See functions/intasend.js and SETUP-INTASEND.md (once
// written) for the full picture.
// INTASEND_API_SECRET is IntaSend's own "Secret key" from their dashboard
// (Settings -> API Keys) — ISSecretKey_test_... in sandbox, ISSecretKey_
// live_... once the business is verified for real payouts. Same handling
// as every other secret here: never in this file or the repo, only Secret
// Manager.
const INTASEND_API_SECRET = defineSecret('INTASEND_API_SECRET');
// Our own shared secret, same pattern as MPESA_WEBHOOK_SECRET — embedded
// as ?key=... in the callback URL we give IntaSend, so a stranger who finds
// this function's public URL can't feed it a fake "payout confirmed" and
// pollute Finance. Unrelated to anything IntaSend itself issues; set it
// yourself the same way (firebase functions:secrets:set INTASEND_WEBHOOK_SECRET).
const INTASEND_WEBHOOK_SECRET = defineSecret('INTASEND_WEBHOOK_SECRET');
const INTASEND_SECRETS = [INTASEND_API_SECRET, INTASEND_WEBHOOK_SECRET, MPESA_CALLBACK_BASE_URL];

const ALL_SECRETS = [MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET, MPESA_SHORTCODE, MPESA_PASSKEY, MPESA_ENV, MPESA_CALLBACK_BASE_URL, MPESA_ACCOUNT_TYPE, MPESA_WEBHOOK_SECRET, MPESA_STORE_NUMBER];
const B2C_SECRETS = ALL_SECRETS.concat([MPESA_INITIATOR_NAME, MPESA_INITIATOR_PASSWORD, MPESA_B2C_CERT, MPESA_SECURITY_CREDENTIAL, MPESA_PAYOUT_CONSUMER_KEY, MPESA_PAYOUT_CONSUMER_SECRET, MPESA_PAYOUT_SHORTCODE]);
// initiateDeposit can send its STK Push from either account (see the
// `account` field it reads below), so it needs both credential sets —
// unlike B2C_SECRETS it does NOT need the Initiator/B2C secrets, since
// collecting via STK never touches B2C at all.
const DEPOSIT_SECRETS = ALL_SECRETS.concat([MPESA_PAYOUT_CONSUMER_KEY, MPESA_PAYOUT_CONSUMER_SECRET, MPESA_PAYOUT_SHORTCODE, MPESA_PAYOUT_PASSKEY]);

// Kill-switch for the "Send via M-Pesa" payout feature (initiateWithdrawal
// below). Leave this false until Safaricom has actually enabled B2C API
// access on the Paybill (1307475) specifically — a business approval on top
// of just having the Paybill number itself (see SETUP-B2C.md) — AND you've
// confirmed the Paybill actually has enough of its own balance to pay out
// from. Note that money landing in the Till does NOT automatically become
// available in the Paybill — they're separate M-Pesa accounts unless
// Safaricom's back office has specifically linked the Till to the Paybill
// as an Agent/Store relationship (ask Safaricom or check the Org Portal if
// you're not sure); otherwise the farm needs its own process for moving
// float from the Till into the Paybill before payouts can draw on it. Flip
// this to true once B2C is confirmed working end-to-end for the Paybill —
// no redeploy of anything else needed, just this one flag plus
// `firebase deploy --only functions`.
const PAYOUTS_ENABLED = true;

// A pre-generated SecurityCredential is a long base64 blob (a few hundred
// characters) — same threshold used for the certificate check, so a leftover
// placeholder like "not-set-yet" is never mistaken for a real value.
function looksConfigured(value) {
  return String(value || '').trim().length >= 100;
}

// Resolves the SecurityCredential to send Safaricom: prefer a pre-generated
// value (MPESA_SECURITY_CREDENTIAL) when one's actually set, otherwise fall
// back to computing it from the certificate + password as before.
function resolveSecurityCredential({ precomputed, initiatorPassword, certPem }) {
  if (looksConfigured(precomputed)) return String(precomputed).trim();
  return buildSecurityCredential({ initiatorPassword, certPem });
}

// Secrets set via `echo value| firebase functions:secrets:set NAME --data-file -`
// (a common workaround on Windows when the interactive prompt won't accept a
// paste) come through with a trailing newline, since `echo` always appends
// one. That extra whitespace silently breaks things like the Base64 Basic
// Auth header sent to Safaricom, so every secret is trimmed before use.
function sval(secretRef, fallback) {
  const v = (secretRef.value() || '').trim();
  return v || fallback || '';
}

// ---------------------------------------------------------------------------
// Installation-order notifications — email via SendGrid, SMS via Africa's
// Talking. Entirely best-effort: sendOrderNotification() below never throws
// (it catches its own errors and just logs them), so a missing or
// misconfigured secret, a bounced email, or Africa's Talking being down can
// NEVER block the underlying order action — the price still gets set, the
// payment still gets recorded, the order still gets marked installed,
// exactly like MPESA_WEBHOOK_SECRET being unset is a safe no-op elsewhere
// in this file. See HOW-TO-ORDER-NOTIFICATIONS.md for the one-time setup
// for each (creating an account, verifying a sender, getting an API key).
//
// Defined up here (rather than down by the rest of the Installation Orders
// code, near ORDERS_REF) specifically so mpesaStkCallback below — which is
// defined earlier in the file — can reference ORDER_NOTIFICATION_SECRETS
// without a "cannot access before initialization" error: a const used
// inside a function body is fine to reference before its declaration (the
// function doesn't run until later), but mpesaStkCallback's own onRequest()
// OPTIONS OBJECT is evaluated immediately, at module-load time, as soon as
// this file is require()'d — so every const it touches has to already be
// initialized by the time that line runs, not just by the time the handler
// itself is called.
const SENDGRID_API_KEY = defineSecret('SENDGRID_API_KEY');
const SENDGRID_FROM_EMAIL = defineSecret('SENDGRID_FROM_EMAIL'); // must be a verified sender in your SendGrid account
const AFRICASTALKING_USERNAME = defineSecret('AFRICASTALKING_USERNAME'); // "sandbox" while testing
const AFRICASTALKING_API_KEY = defineSecret('AFRICASTALKING_API_KEY');
const AFRICASTALKING_SENDER_ID = defineSecret('AFRICASTALKING_SENDER_ID'); // optional — leave unset to use the shared Africa's Talking shortcode
// Africa's Talking's WhatsApp Business number for your account — a separate
// one-time setup in the AT dashboard (Chat > WhatsApp) from plain SMS, and
// needed in addition to AFRICASTALKING_USERNAME/AFRICASTALKING_API_KEY
// above (those two are reused as-is for WhatsApp — same AT account, same
// API key). Leave unset and WhatsApp sending is simply skipped; SMS and
// email still go out as normal. See HOW-TO-ORDER-NOTIFICATIONS.md.
const AFRICASTALKING_WA_NUMBER = defineSecret('AFRICASTALKING_WA_NUMBER');
// Where order.html is actually hosted, so a notification can link back to
// the farmer's own status/pay page, e.g. https://kenokip-farm.web.app —
// leave unset to just omit the link from messages.
const ORDER_PAGE_BASE_URL = defineSecret('ORDER_PAGE_BASE_URL');

const ORDER_NOTIFICATION_SECRETS = [
  SENDGRID_API_KEY, SENDGRID_FROM_EMAIL,
  AFRICASTALKING_USERNAME, AFRICASTALKING_API_KEY, AFRICASTALKING_SENDER_ID,
  AFRICASTALKING_WA_NUMBER,
  ORDER_PAGE_BASE_URL,
];

function moneyKsh(n) { return 'KSh ' + Math.round(Number(n) || 0).toLocaleString('en-US'); }

function orderLinkFor(orderId) {
  const base = sval(ORDER_PAGE_BASE_URL);
  if (!base || !orderId) return '';
  return base.replace(/\/+$/, '') + '/order.html?order=' + orderId;
}

function orderNotificationText(order, orderId, kind, extra) {
  extra = extra || {};
  const name = order.farmName || 'your farm';
  const link = orderLinkFor(orderId);
  const linkLine = link ? (' ' + link) : '';
  switch (kind) {
    case 'quoted': {
      const total = moneyKsh(order.feeTotal);
      const dep = order.feeDeposit > 0 ? (' (deposit ' + moneyKsh(order.feeDeposit) + ')') : '';
      return 'Kenokip Farm: your installation request for ' + name + ' has been priced at ' + total + dep + '. Pay here:' + linkLine;
    }
    case 'deposit_paid':
      return 'Kenokip Farm: deposit received for ' + name + '. Remaining balance: ' + moneyKsh(extra.amountDue || 0) + '. Pay the rest here:' + linkLine;
    case 'paid_in_full':
      return 'Kenokip Farm: payment complete for ' + name + '! Your license key: ' + (order.licenseKey || extra.licenseKey || '—') + '. Full details:' + linkLine;
    case 'installed':
      return 'Kenokip Farm: your app for ' + name + ' has been marked installed. Welcome aboard!';
    case 'cancelled':
      return 'Kenokip Farm: your installation request for ' + name + ' has been cancelled.' + (extra.reason ? (' Reason: ' + extra.reason) : '');
    case 'refunded':
      return 'Kenokip Farm: a refund of ' + moneyKsh(extra.amount || 0) + ' has been recorded for ' + name + '.';
    default:
      return 'Kenokip Farm: there is an update on your installation request for ' + name + '.' + linkLine;
  }
}

// Each send*() function below returns a short status string instead of just
// resolving silently — 'sent', or a 'skipped-...' reason — so
// sendOrderNotification can log exactly what happened for every channel on
// every order action. Before this, a skip (not configured, or no
// email/phone on the order) and a genuine success both produced zero log
// output, which made "nothing arrived" impossible to diagnose from the logs
// alone. Only an actual API failure still throws (caught by the caller).
async function sendOrderEmail(order, text, subject) {
  const apiKey = sval(SENDGRID_API_KEY);
  const from = sval(SENDGRID_FROM_EMAIL);
  const to = String(order.email || '').trim();
  if (!apiKey || !from) return 'skipped-not-configured';
  if (!to) return 'skipped-no-recipient';
  const fetch = require('node-fetch');
  const resp = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: to }] }],
      from: { email: from, name: 'Kenokip Farm' },
      subject: subject,
      content: [{ type: 'text/plain', value: text }],
    }),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error('SendGrid ' + resp.status + ': ' + body.slice(0, 300));
  }
  return 'sent to ' + to;
}

// order.phone is stored digits-only (e.g. "254711222333" — see
// normalizePhone above); Africa's Talking's JSON APIs (bulk SMS, WhatsApp)
// want it in full E.164 with a leading "+" (e.g. "+254711222333"), as shown
// in their own sample payloads.
function e164Phone(phone) {
  const digits = String(phone || '').trim();
  if (!digits) return '';
  return digits.charAt(0) === '+' ? digits : '+' + digits;
}

// Uses Africa's Talking's classic /version1/messaging endpoint (form-encoded,
// not JSON) — this one has been stable on both sandbox and live accounts for
// years. The newer JSON /version1/messaging/bulk endpoint 404'd on this
// sandbox account, so we don't use it.
async function sendOrderSms(order, text) {
  const username = sval(AFRICASTALKING_USERNAME);
  const apiKey = sval(AFRICASTALKING_API_KEY);
  const senderId = sval(AFRICASTALKING_SENDER_ID);
  const to = e164Phone(order.phone);
  if (!username || !apiKey) return 'skipped-not-configured';
  if (!to) return 'skipped-no-recipient';
  const fetch = require('node-fetch');
  const isSandbox = username === 'sandbox';
  const url = isSandbox
    ? 'https://api.sandbox.africastalking.com/version1/messaging'
    : 'https://api.africastalking.com/version1/messaging';
  const form = new URLSearchParams();
  form.set('username', username);
  form.set('to', to);
  form.set('message', text);
  if (senderId) form.set('from', senderId);
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'apiKey': apiKey,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
    },
    body: form.toString(),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error("Africa's Talking " + resp.status + ': ' + body.slice(0, 300));
  }
  const respBody = await resp.text().catch(() => '');
  return 'sent to ' + to + (isSandbox ? ' (SANDBOX — only delivers to numbers registered as test numbers in the AT simulator)' : '') + ' — ' + respBody.slice(0, 200);
}

async function sendOrderWhatsapp(order, text) {
  const username = sval(AFRICASTALKING_USERNAME);
  const apiKey = sval(AFRICASTALKING_API_KEY);
  const waNumber = sval(AFRICASTALKING_WA_NUMBER);
  const to = e164Phone(order.phone);
  if (!username || !apiKey) return 'skipped-not-configured';
  if (!to) return 'skipped-no-recipient';
  // A placeholder value like "not-set-yet" (used as a workaround for
  // Firebase's "secret payload cannot be empty" error when this secret was
  // first created) is non-empty but obviously not a real number — skip
  // quietly rather than making a doomed API call every time.
  if (!waNumber || waNumber.charAt(0) !== '+') return 'skipped-no-wa-number';
  const fetch = require('node-fetch');
  const resp = await fetch('https://chat.africastalking.com/whatsapp/message/send', {
    method: 'POST',
    headers: { 'apikey': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({
      username: username,
      waNumber: waNumber,
      phoneNumber: to,
      body: { message: text },
    }),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error("Africa's Talking WhatsApp " + resp.status + ': ' + body.slice(0, 300));
  }
  return 'sent to ' + to;
}

// The one function every order-status change below calls. Fires email,
// SMS, and WhatsApp all in parallel and swallows every failure itself (on
// top of each call site's own try/catch) — see the comment above
// ORDER_NOTIFICATION_SECRETS. A farmer with no email on file simply never
// gets the email leg; no AFRICASTALKING_WA_NUMBER set simply skips
// WhatsApp; SMS is the one channel that's been live the longest and acts
// as the fallback that's most likely to actually reach someone.
async function sendOrderNotification(order, orderId, kind, extra) {
  try {
    const text = orderNotificationText(order, orderId, kind, extra);
    const subject = 'Kenokip Farm — update on your installation request';
    const [emailResult, smsResult, waResult] = await Promise.all([
      sendOrderEmail(order, text, subject).catch((err) => { logger.error('Order email notification failed', err, { orderId, kind }); return 'error: ' + err.message; }),
      sendOrderSms(order, text).catch((err) => { logger.error('Order SMS notification failed', err, { orderId, kind }); return 'error: ' + err.message; }),
      sendOrderWhatsapp(order, text).catch((err) => { logger.error('Order WhatsApp notification failed', err, { orderId, kind }); return 'error: ' + err.message; }),
    ]);
    logger.info('Order notification results', { orderId, kind, email: emailResult, sms: smsResult, whatsapp: waResult });
  } catch (err) {
    logger.error('sendOrderNotification failed', err, { orderId, kind });
  }
}

const FINANCE_REF = () => db.collection('finance').doc('kenokip');
const FARM_REF = () => db.collection('farms').doc('kenokip');
const moneyStore = require('./money')(admin, db);
const MPESA_QUERIES_REF = () => db.collection('mpesaQueries');

// Same egg price the app itself uses (see EGG_UNIT_VALUE_KSH in index.html)
// — kept as its own constant here rather than shared code because this
// backend and the static app are deployed completely separately. If you
// ever change the app's price per egg, change this to match.
const EGG_UNIT_VALUE_KSH = 20;

// Safaricom's async webhook can — and in production, does — reach us before
// this function's own "mark this pending" write finishes (confirmed: Check
// Balance requests were getting stuck forever showing "Checking..." because
// mpesaAccountBalanceResult was landing within ~2 seconds, and the plain
// .set() that used to run here replaces the ENTIRE document, silently
// erasing the real result the webhook had just written moments earlier).
// Wrapping this in a transaction closes that race: if a final status
// (done/failed) is already sitting there by the time we get here, we leave
// it alone instead of stomping it back to "pending".
async function markQueryPending(conversationId, data) {
  const ref = MPESA_QUERIES_REF().doc(conversationId);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists ? snap.data() : null;
    if (existing && (existing.status === 'done' || existing.status === 'failed')) {
      return; // the real result already arrived — don't overwrite it
    }
    tx.set(ref, { status: 'pending', ...data }, { merge: true });
  });
}

// Account Balance and Transaction Status are read-only lookups (they never
// move money), so — unlike initiateWithdrawal — they don't need a TOTP
// code, and are gated the same as "can see Finance at all" for the two
// admin-level roles: administrator or co-administrator. (Financial Staff
// can already see Finance's running balance and every transaction in the
// app itself, so these two are about reconciling against Safaricom's own
// records specifically, not a new kind of access.)
function requireAdminLevelRole(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const role = request.auth.token.role;
  if (role !== 'administrator' && role !== 'coadmin') {
    throw new HttpsError('permission-denied', 'Only the administrator or co-administrator can do this.');
  }
  return request.auth;
}

// Where the webhook key actually came from on THIS request. Checked in two
// places, in order:
//   1. The query string (?key=...) — how the STK/B2C callback URLs work,
//      and how C2B originally worked here too. Confirmed reliable for
//      STK/B2C, because those callback URLs are handed to Safaricom fresh
//      inside each individual API call and echoed straight back.
//   2. A trailing URL PATH segment (.../c2bConfirmation/<key>) — added
//      because Safaricom's C2B URL *registration* (a one-time, stored
//      setting per shortcode, unlike STK/B2C's per-request callback URL) is
//      widely reported to silently drop query strings from the
//      Confirmation/ValidationURL it stores, while it can't drop part of
//      the path — that's the address itself. If C2B keeps getting rejected
//      even right after confirming the secret matches on both ends, this is
//      almost always why: the ?key=... Safaricom was GIVEN during
//      registration never actually comes back on the real webhook call.
//      registerC2BUrls.js registers using this path form for exactly that
//      reason (see its own comments).
// Skips the bare function name itself ("c2bConfirmation" with nothing
// appended) so a URL with no key at all doesn't accidentally "match" its
// own route name.
function extractProvidedKeyInfo(req) {
  if (req.query && req.query.key) {
    return { value: String(req.query.key), source: 'query' };
  }
  var pathOnly = String(req.path || (req.originalUrl || '').split('?')[0] || '');
  var segments = pathOnly.split('/').filter(Boolean);
  if (segments.length) {
    var last = segments[segments.length - 1];
    if (!/^c2b(Validation|Confirmation)$/i.test(last)) {
      try { return { value: decodeURIComponent(last), source: 'path' }; } catch (e) { return { value: last, source: 'path' }; }
    }
  }
  return { value: '', source: 'none' };
}

// See the MPESA_WEBHOOK_SECRET comment above. Pure check, no side effects —
// split out from checkWebhookSecret() so the C2B logger below can record
// whether a call was accepted or rejected before a response is sent.
function webhookKeyMatches(req) {
  const configured = sval(MPESA_WEBHOOK_SECRET);
  // Not set up: refuse. Accepting unsigned callbacks would let anyone who
  // knows the URL record a fake payment.
  if (!configured) { logger.error('MPESA_WEBHOOK_SECRET is not set — refusing M-Pesa callback. Set it with: firebase functions:secrets:set MPESA_WEBHOOK_SECRET'); return false; }
  const provided = extractProvidedKeyInfo(req).value;
  return timingSafeStringEqual(provided, configured);
}

// Returns true (and lets the caller continue) when the request is allowed
// through; returns false (and has already sent a 403) when it wasn't —
// every onRequest handler below starts with
// `if (!checkWebhookSecret(req, res)) return;`.
// The callback key for an outgoing request. Refuses to start the request
// when the secret isn't set, because its callback would be refused and the
// payment would never be recorded.
function requireWebhookKey(secretRef, name) {
  const key = sval(secretRef);
  if (!key) {
    logger.error(name + ' is not set — refusing to start a payment request whose callback could not be verified.');
    throw new HttpsError('failed-precondition', 'Payments are paused: the webhook secret (' + name + ') is not set on the server. Ask the administrator to set it — see SETUP-SECURITY.md.');
  }
  return key;
}

function checkWebhookSecret(req, res) {
  if (webhookKeyMatches(req)) return true;
  logger.warn('Webhook called with a missing/incorrect key', { path: req.path });
  res.status(403).send('forbidden');
  return false;
}

// Diagnostic trail for the Till (C2B) webhooks specifically — these are the
// ones Safaricom calls automatically and registers only once (see the
// comment above c2bValidation/c2bConfirmation), so when they silently stop
// arriving there's normally no way to tell from inside the app at all. Every
// call — accepted or rejected — gets one row here, so the admin can open the
// Team page after a real till payment and see whether Safaricom even
// reached us, and if so what we did with it. Never throws: a logging
// failure must never break the actual webhook response Safaricom needs.
// Firebase's own JSON body-parsing (what fills in req.body) is applied by
// the Functions Framework for the function's own exact path — the extra
// path segment C2B's key now lives in (see extractProvidedKeyInfo above)
// bypasses it, so req.body can come back empty on a real Safaricom call
// even though the key on that same request is read and matched just fine
// (req.path isn't affected the same way). req.rawBody, though, is captured
// by Firebase at the raw HTTP layer before any of that routing/parsing
// happens, so it's always present regardless — this falls back to parsing
// it ourselves whenever req.body didn't come through, which is what
// actually fixed a real till payment logging as "Accepted" with no amount.
function resolveC2BBody(req) {
  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length) {
    return { body: req.body, bodySource: 'req.body', rawBodyBytes: req.rawBody ? req.rawBody.length : null };
  }
  if (req.rawBody && req.rawBody.length) {
    try {
      return { body: JSON.parse(req.rawBody.toString('utf8')), bodySource: 'rawBody-fallback', rawBodyBytes: req.rawBody.length };
    } catch (e) { /* not JSON — fall through */ }
  }
  return { body: req.body || {}, bodySource: 'empty', rawBodyBytes: req.rawBody ? req.rawBody.length : null };
}

async function logC2BCall(endpoint, req, accepted, extra) {
  try {
    const resolved = resolveC2BBody(req);
    const b = resolved.body;
    const keyInfo = extractProvidedKeyInfo(req);
    await db.collection('c2bLog').add(Object.assign({
      at: admin.firestore.FieldValue.serverTimestamp(),
      endpoint: endpoint,
      accepted: !!accepted,
      // Where the key came from on this call (or 'none' if neither the
      // query string nor the path carried one at all) — the single most
      // useful thing here when a call is Rejected: 'none' means Safaricom
      // dropped it entirely (a registration/URL-format problem), while
      // 'query' or 'path' with still-Rejected means a real value arrived
      // but didn't match MPESA_WEBHOOK_SECRET (a secret-mismatch problem).
      keySource: keyInfo.source,
      // How the payload below was obtained — 'req.body' (Firebase's own
      // parsing worked normally), 'rawBody-fallback' (Firebase's own
      // parsing came back empty, so this was parsed from req.rawBody
      // instead — see resolveC2BBody), or 'empty' (neither had anything,
      // a genuinely bodyless call). Tells apart "our fallback saved this
      // call" from "there was truly nothing to read".
      bodySource: resolved.bodySource,
      rawBodyBytes: resolved.rawBodyBytes,
      transId: b.TransID || null,
      amount: b.TransAmount != null ? Number(b.TransAmount) : null,
      msisdn: b.MSISDN || null,
      payer: [b.FirstName, b.MiddleName, b.LastName].filter(Boolean).join(' ') || null,
      shortCode: b.BusinessShortCode || null,
      rawBody: b,
    }, extra || {}));
  } catch (err) {
    logger.error('logC2BCall failed', err);
  }
}

function normalizePhone(raw) {
  if (!raw) return null;
  var digits = String(raw).replace(/\D/g, '');
  if (digits.length === 9) digits = '254' + digits;
  else if (digits.length === 10 && digits.charAt(0) === '0') digits = '254' + digits.slice(1);
  else if (digits.length === 12 && digits.indexOf('254') === 0) { /* already fine */ }
  else return null;
  return /^254(7|1)\d{8}$/.test(digits) ? digits : null;
}

// Safaricom timestamps look like 20260828114530 (YYYYMMDDHHmmss).
function isoDateFromMpesaTimestamp(v) {
  var s = String(v || '');
  if (s.length < 8) return null;
  return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
}

// Adds a transaction to the shared Finance doc, skipping it if a
// transaction with the same id was already recorded (Safaricom retries
// webhooks, so this keeps a retried callback from double-counting).
//
// A deposit (real money actually received — via STK push or straight to
// the Till) is mirrored into the farm's Income list in the same
// transaction, under a fixed id ("inc_fin_<txnId>"), so a till payment
// shows up as Income automatically — same rule as a manually-entered
// Finance deposit (see proposeFinanceEntry in roles.js). Withdrawals/B2C
// payouts are never mirrored — only the income direction was asked for.
async function addTransactionIfNew(txn) {
  const ref = FINANCE_REF();
  const farmRef = FARM_REF();
  await db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    const data = snap.exists ? snap.data() : { openingBalance: 0, openingDate: new Date().toISOString().slice(0, 10), transactions: [] };
    const existing = Array.isArray(data.transactions) ? data.transactions : [];
    if (existing.some((x) => x.id === txn.id)) return;

    const farmSnap = (txn.type === 'deposit' && !txn.noIncome) ? await t.get(farmRef) : null;

    if (farmSnap && farmSnap.exists) {
      // Idempotent: the income id is fixed per transaction, so a retried
      // webhook rewrites the same record rather than adding a second one.
      const incomeId = 'inc_fin_' + txn.id;
      moneyStore.txPutIncome(t, farmSnap, incomeId, { date: txn.date, category: txn.category || 'M-Pesa / Bank', amount: txn.amount, note: txn.note || 'Received into Finance', linkedFinanceId: txn.id });
    }

    t.set(ref, Object.assign({}, data, { transactions: existing.concat([txn]) }), { merge: true });
  });
}

// Called from the app when the administrator or Financial Staff taps "Add
// via M-Pesa". Sends the real Safaricom STK Push prompt to their own phone —
// the PIN is entered there, on Safaricom's own screen, never in this app.
// This is a deposit (money coming in), so — same as any other deposit —
// it doesn't need the administrator's approval even when Financial Staff
// starts it.
//
// `account` picks which of the two shortcodes gets paid: 'till' (default —
// the ordinary collections account) or 'paybill' (Paybill 1307475). These
// are two separate real M-Pesa balances — see the note on PAYOUTS_ENABLED
// above — so money sent to one is NOT automatically available from the
// other. The callback URL carries the choice through as `?acct=...` so
// mpesaStkCallback below can label the resulting Finance entry correctly.
exports.initiateDeposit = onCall({ secrets: DEPOSIT_SECRETS, region: 'us-central1' }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in first.');
  }
  const role = request.auth.token.role;
  const isFinancialStaff = role === 'employee' && request.auth.token.jobTitle === 'financial';
  if (role !== 'administrator' && !isFinancialStaff) {
    throw new HttpsError('permission-denied', 'Only the administrator or financial staff can start M-Pesa deposits.');
  }
  const amount = Number(request.data && request.data.amount);
  const phone = normalizePhone(request.data && request.data.phone);
  const account = (request.data && request.data.account === 'paybill') ? 'paybill' : 'till';
  if (!amount || amount <= 0) throw new HttpsError('invalid-argument', 'Enter a valid amount.');
  if (!phone) throw new HttpsError('invalid-argument', 'Enter a valid Safaricom number, e.g. 0712345678.');

  const webhookKey = requireWebhookKey(MPESA_WEBHOOK_SECRET, 'MPESA_WEBHOOK_SECRET');
  const callbackUrl = `${sval(MPESA_CALLBACK_BASE_URL)}/mpesaStkCallback?acct=${account}` + (webhookKey ? `&key=${encodeURIComponent(webhookKey)}` : '');
  const stkParams = account === 'paybill' ? {
    env: sval(MPESA_ENV, 'sandbox'),
    consumerKey: sval(MPESA_PAYOUT_CONSUMER_KEY),
    consumerSecret: sval(MPESA_PAYOUT_CONSUMER_SECRET),
    shortcode: sval(MPESA_PAYOUT_SHORTCODE),
    passkey: sval(MPESA_PAYOUT_PASSKEY),
    accountType: 'paybill',
    phone,
    amount,
    callbackUrl,
    accountRef: 'KenokipFarm',
    description: 'Kenokip Farm deposit',
  } : {
    env: sval(MPESA_ENV, 'sandbox'),
    consumerKey: sval(MPESA_CONSUMER_KEY),
    consumerSecret: sval(MPESA_CONSUMER_SECRET),
    shortcode: sval(MPESA_SHORTCODE),
    storeNumber: sval(MPESA_STORE_NUMBER),
    passkey: sval(MPESA_PASSKEY),
    accountType: sval(MPESA_ACCOUNT_TYPE, 'till'),
    phone,
    amount,
    callbackUrl,
    accountRef: 'KenokipFarm',
    description: 'Kenokip Farm deposit',
  };
  try {
    const result = await stkPush(stkParams);
    return {
      ok: true,
      message: 'Check ' + phone + ' now — enter your M-Pesa PIN there to complete the deposit.',
      checkoutRequestId: result.CheckoutRequestID,
    };
  } catch (err) {
    logger.error('STK push failed', err, { account });
    throw new HttpsError('internal', 'Could not reach M-Pesa. Try again in a moment.');
  }
});

// Safaricom calls this once the customer (owner, in this flow) responds to
// the STK Push prompt on their phone, whether they completed it or not.
exports.mpesaStkCallback = onRequest({ secrets: [MPESA_WEBHOOK_SECRET, ...ORDER_NOTIFICATION_SECRETS] }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  try {
    const stk = req.body && req.body.Body && req.body.Body.stkCallback;
    if (!stk) { res.status(200).send('ignored'); return; }
    // Which shortcode this particular push went out on — carried through
    // from initiateDeposit's `?acct=...` query param so a Paybill deposit
    // is never mistaken for Till income in Finance (they're separate real
    // M-Pesa balances). Missing/unrecognized defaults to 'till', matching
    // every deposit sent before this parameter existed.
    const acct = (req.query && req.query.acct === 'paybill') ? 'paybill' : 'till';
    if (stk.ResultCode === 0) {
      const items = (stk.CallbackMetadata && stk.CallbackMetadata.Item) || [];
      const get = (name) => { const it = items.find((i) => i.Name === name); return it ? it.Value : undefined; };
      const amount = Number(get('Amount') || 0);
      const receipt = get('MpesaReceiptNumber');
      const phone = get('PhoneNumber');

      // Installation-order payments (order.html's "Pay now", handled by
      // payOrderFee above) land on this exact same webhook — Safaricom has
      // no idea it's a different kind of payment, it's still just a Till
      // STK Push. The only way to tell them apart is the CheckoutRequestID:
      // payOrderFee records one in pendingOrderPayments before returning,
      // so check that FIRST. A match means this is YOUR business revenue
      // for an app installation, never a farm's own deposit — handle it
      // completely separately and return, so it's never written to any
      // farm's `finance` collection below.
      const pendingOrderSnap = await PENDING_ORDER_PAYMENTS_REF().doc(stk.CheckoutRequestID).get();
      if (pendingOrderSnap.exists) {
        const pending = pendingOrderSnap.data() || {};
        const orderId = pending.orderId;
        try {
          if (orderId) {
            const orderRef = ORDERS_REF().doc(orderId);
            let notifyKind = null;
            let notifyExtra = {};
            let orderDataForNotify = null;
            await db.runTransaction(async (tx) => {
              const orderSnap = await tx.get(orderRef);
              if (!orderSnap.exists) return;
              const o = orderSnap.data() || {};
              const amountPaid = (Number(o.amountPaid) || 0) + (amount || Number(pending.amount) || 0);
              const feeTotal = Number(o.feeTotal) || 0;
              const feeDeposit = Number(o.feeDeposit) || 0;
              const update = { amountPaid };
              if (feeTotal > 0 && amountPaid >= feeTotal) {
                update.status = 'paid_in_full';
                if (!o.licenseKey) update.licenseKey = randomLicenseKey();
              } else if (feeDeposit > 0 && amountPaid >= feeDeposit) {
                update.status = 'deposit_paid';
              }
              tx.set(orderRef, update, { merge: true });
              // Notification fires AFTER the transaction commits (below,
              // outside this callback) — never from inside it, since a
              // transaction can retry and we'd risk emailing/texting twice.
              if (update.status) {
                notifyKind = update.status;
                notifyExtra = { amountDue: Math.max(0, feeTotal - amountPaid), licenseKey: update.licenseKey || o.licenseKey };
                orderDataForNotify = Object.assign({}, o, update);
              }
            });
            if (notifyKind && orderDataForNotify) {
              await sendOrderNotification(orderDataForNotify, orderId, notifyKind, notifyExtra);
            }
          } else {
            logger.error('Pending order payment had no orderId', { checkoutRequestId: stk.CheckoutRequestID });
          }
        } catch (err) {
          logger.error('Failed to apply installation-order payment', err, { orderId });
        }
        // Done either way — delete the pending marker so it's never
        // reprocessed, and never fall through to the farm-deposit logic
        // below for this callback.
        await pendingOrderSnap.ref.delete().catch(() => {});
        res.status(200).send('ok');
        return;
      }

      await addTransactionIfNew({
        id: 'mpesa_' + (receipt || stk.CheckoutRequestID),
        date: isoDateFromMpesaTimestamp(get('TransactionDate')) || new Date().toISOString().slice(0, 10),
        type: 'deposit',
        amount: amount,
        note: 'Received via kenokipfarm' + (acct === 'paybill' ? ' Paybill' : '') + ' (M-Pesa' + (receipt ? ' ' + receipt : '') + (phone ? ', ' + phone : '') + ')',
        source: acct === 'paybill' ? 'mpesa-stk-paybill' : 'mpesa-stk',
      });
    } else {
      logger.info('STK push not completed: ' + stk.ResultDesc, { account: acct });
    }
  } catch (err) {
    logger.error('mpesaStkCallback error', err);
  }
  // Always 200 — Safaricom retries on anything else, which would just
  // duplicate-process a transaction we already handled or skipped.
  res.status(200).send('ok');
});

// Administrator taps "Send via M-Pesa" — pushes real money OUT to one or
// more recipients' phones via Safaricom's B2C API, up to MAX_PAYOUT_BATCH
// at a time (see mpesaWithdrawFormHtml/payoutPinQuickPinHtml in app.js).
// Two things stand between a tap and real money moving: (1) role check,
// right below — the administrator only, since sending is the one action in
// this app that's both real and irreversible; and (2) the administrator's
// dedicated Payout PIN, confirmed via financeGuard's shared verifyPayoutPin
// helper before anything is sent to Safaricom at all. (Fingerprint/Face is
// no longer offered as an alternative here — removed per the
// administrator's own request; a full-screen Payout PIN entry, separate
// from the personal Finance PIN used elsewhere, is the only confirmation
// now.) A wrong PIN here counts toward the same shared 3-strikes lockout as
// every other Finance security check, and alerts the administrator the
// same way — ONE check confirms the whole batch, not one per recipient,
// since from the administrator's point of view this is one "send" action
// that happens to fan out to several people. Nothing is written to the
// Finance ledger from this function directly — that only happens from
// mpesaB2CResult below, once Safaricom actually confirms each payout went
// through (exactly the same pattern as mpesaStkCallback for deposits).
const MAX_PAYOUT_BATCH = 5;
exports.initiateWithdrawal = onCall({ secrets: B2C_SECRETS, region: 'us-central1' }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in first.');
  }
  if (request.auth.token.role !== 'administrator') {
    throw new HttpsError('permission-denied', 'Only the administrator can send money out.');
  }
  if (!PAYOUTS_ENABLED) {
    throw new HttpsError('failed-precondition', "Payouts aren't available on this M-Pesa account yet.");
  }
  await financeGuard.helpers.assertNotLocked();

  const pin = request.data && request.data.pin != null ? String(request.data.pin) : null;
  if (!pin) throw new HttpsError('invalid-argument', 'Enter your Payout PIN.');

  // Accepts either a single {amount, phone, note} payout (back-compat with
  // any older client) or a batch of up to MAX_PAYOUT_BATCH under
  // `recipients` — the app's "pay many in one batch" option.
  let recipientsInput = Array.isArray(request.data && request.data.recipients) ? request.data.recipients : null;
  if (!recipientsInput) {
    recipientsInput = [{ amount: request.data && request.data.amount, phone: request.data && request.data.phone, note: request.data && request.data.note }];
  }
  if (!recipientsInput.length) throw new HttpsError('invalid-argument', 'Add at least one recipient.');
  if (recipientsInput.length > MAX_PAYOUT_BATCH) {
    throw new HttpsError('invalid-argument', `Send to at most ${MAX_PAYOUT_BATCH} recipients at a time.`);
  }
  const recipients = recipientsInput.map((r) => ({
    amount: Number(r && r.amount),
    phone: normalizePhone(r && r.phone),
    note: String((r && r.note) || '').slice(0, 100),
  }));
  for (const r of recipients) {
    if (!r.amount || r.amount <= 0) throw new HttpsError('invalid-argument', 'Enter a valid amount for every recipient.');
    if (!r.phone) throw new HttpsError('invalid-argument', 'Enter a valid Safaricom number for every recipient, e.g. 0712345678.');
  }

  // Throws (failed-precondition / invalid-argument) on a wrong Payout PIN —
  // nothing below this line runs, and the shared lockout streak advances,
  // unless it passes.
  try {
    await financeGuard.helpers.verifyPayoutPin(request.auth.uid, pin);
  } catch (err) {
    await financeGuard.helpers.onFail(request, 'payout-pin', (err && err.message) || 'unknown');
    throw err;
  }
  await financeGuard.helpers.onSuccess(request, 'payout-pin');

  const certPem = sval(MPESA_B2C_CERT);
  const precomputedCred = sval(MPESA_SECURITY_CREDENTIAL);
  const initiatorName = sval(MPESA_INITIATOR_NAME);
  const initiatorPassword = sval(MPESA_INITIATOR_PASSWORD);
  const haveCredentialSource = looksConfigured(precomputedCred) || (certPem && initiatorPassword);
  if (!initiatorName || !haveCredentialSource) {
    throw new HttpsError('failed-precondition', "B2C isn't set up on this deployment yet — see SETUP-B2C.md.");
  }
  const callbackBase = sval(MPESA_CALLBACK_BASE_URL);
  const webhookKey = requireWebhookKey(MPESA_WEBHOOK_SECRET, 'MPESA_WEBHOOK_SECRET');
  const webhookQs = webhookKey ? `?key=${encodeURIComponent(webhookKey)}` : '';
  const securityCredential = resolveSecurityCredential({ precomputed: precomputedCred, initiatorPassword, certPem });

  // Sent one at a time, not in parallel — if Safaricom (or the account's
  // own balance) rejects one partway through a batch, every recipient
  // already sent before it still went out correctly, and the response
  // below says exactly which succeeded and which didn't, instead of an
  // all-or-nothing failure hiding a payout that actually went through.
  const results = [];
  for (const r of recipients) {
    try {
      const result = await b2cSend({
        env: sval(MPESA_ENV, 'sandbox'),
        consumerKey: sval(MPESA_PAYOUT_CONSUMER_KEY),
        consumerSecret: sval(MPESA_PAYOUT_CONSUMER_SECRET),
        shortcode: sval(MPESA_PAYOUT_SHORTCODE),
        initiatorName,
        securityCredential,
        phone: r.phone,
        amount: r.amount,
        remarks: r.note || 'Kenokip Farm payout',
        resultUrl: `${callbackBase}/mpesaB2CResult${webhookQs}`,
        timeoutUrl: `${callbackBase}/mpesaB2CTimeout${webhookQs}`,
        commandId: 'BusinessPayment',
      });
      results.push({ phone: r.phone, amount: r.amount, ok: true, conversationId: result.ConversationID });
    } catch (err) {
      logger.error('B2C send failed for ' + r.phone, err);
      results.push({ phone: r.phone, amount: r.amount, ok: false, error: 'Could not send to this number.' });
    }
  }

  const sentCount = results.filter((x) => x.ok).length;
  const failedCount = results.length - sentCount;
  if (sentCount === 0) {
    throw new HttpsError('internal', results.length === 1
      ? 'Could not send that payout. Check your B2C setup (SETUP-B2C.md) and try again.'
      : 'Could not send any of those payouts. Check your B2C setup (SETUP-B2C.md) and try again.');
  }
  const message = results.length === 1
    ? 'Payout sent to Safaricom — it will show up here once confirmed.'
    : (failedCount === 0
      ? `All ${sentCount} payouts sent to Safaricom — they'll show up here once confirmed.`
      : `${sentCount} of ${results.length} payouts sent; ${failedCount} failed — check the numbers for the one${failedCount === 1 ? '' : 's'} that didn't go through.`);
  return { ok: true, message, results };
});

// Payroll → "Send by M-Pesa": pays one payslip straight to the employee's
// phone through the same B2C account as Finance payouts. Same protections
// as initiateWithdrawal: farm owner (administrator) only, Payout PIN, and
// the shared Finance lockout. The payslip is reserved (pendingPayout) before
// anything is sent so a double tap can't pay twice; it is only marked paid
// when Safaricom confirms in mpesaB2CResult below.
exports.paySalaryViaMpesa = onCall({ secrets: B2C_SECRETS, region: 'us-central1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  if (request.auth.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the farm owner can send salaries by M-Pesa.');
  if (!PAYOUTS_ENABLED) throw new HttpsError('failed-precondition', "Payouts aren't available on this M-Pesa account yet.");
  await financeGuard.helpers.assertNotLocked();
  const d = request.data || {};
  const pin = d.pin != null ? String(d.pin) : '';
  if (!pin) throw new HttpsError('invalid-argument', 'Enter your Payout PIN.');
  const phone = normalizePhone(d.phone);
  if (!phone) throw new HttpsError('invalid-argument', 'Enter a valid Safaricom number, e.g. 0712345678.');
  const slipRef = db.collection('payslips').doc(String(d.id || '').slice(0, 120));
  const slipSnap = await slipRef.get();
  if (!slipSnap.exists) throw new HttpsError('not-found', 'That payslip no longer exists.');
  const slip = slipSnap.data();
  const remaining = Math.max(0, (slip.net || 0) - (slip.paidAmount || 0));
  const amount = Math.round(Math.min(remaining, Number(d.amount) || remaining));
  if (remaining <= 0) throw new HttpsError('failed-precondition', 'This payslip is already fully paid.');
  if (amount < 10) throw new HttpsError('invalid-argument', 'M-Pesa can only send KSh 10 or more.');
  if (!payrollMod.helpers.slipApproved(slip)) throw new HttpsError('failed-precondition', 'Approve this payslip first (Payroll → Payslips → Approve).');

  try { await financeGuard.helpers.verifyPayoutPin(request.auth.uid, pin); }
  catch (err) { await financeGuard.helpers.onFail(request, 'payout-pin', (err && err.message) || 'unknown'); throw err; }
  await financeGuard.helpers.onSuccess(request, 'payout-pin');

  const originatorId = 'KFSAL' + Date.now() + Math.floor(Math.random() * 1000);
  await db.runTransaction(async (t) => {
    const s2 = await t.get(slipRef);
    const p = s2.data() || {};
    if (p.pendingPayout && Date.now() - (p.pendingPayout.atMs || 0) < 15 * 60 * 1000) {
      throw new HttpsError('failed-precondition', 'An M-Pesa payment for this payslip is already on its way. Wait for Safaricom to confirm it.');
    }
    t.set(slipRef, { pendingPayout: { originatorId, amount, phone, atMs: Date.now(), byUid: request.auth.uid }, payoutError: admin.firestore.FieldValue.delete() }, { merge: true });
  });

  const certPem = sval(MPESA_B2C_CERT);
  const precomputedCred = sval(MPESA_SECURITY_CREDENTIAL);
  const initiatorName = sval(MPESA_INITIATOR_NAME);
  const initiatorPassword = sval(MPESA_INITIATOR_PASSWORD);
  if (!initiatorName || !(looksConfigured(precomputedCred) || (certPem && initiatorPassword))) {
    await slipRef.set({ pendingPayout: admin.firestore.FieldValue.delete() }, { merge: true });
    throw new HttpsError('failed-precondition', "M-Pesa payouts aren't set up on this deployment yet — see SETUP-B2C.md.");
  }
  const callbackBase = sval(MPESA_CALLBACK_BASE_URL);
  const webhookKey = requireWebhookKey(MPESA_WEBHOOK_SECRET, 'MPESA_WEBHOOK_SECRET');
  const webhookQs = webhookKey ? `?key=${encodeURIComponent(webhookKey)}` : '';
  try {
    const result = await b2cSend({
      env: sval(MPESA_ENV, 'sandbox'),
      consumerKey: sval(MPESA_PAYOUT_CONSUMER_KEY), consumerSecret: sval(MPESA_PAYOUT_CONSUMER_SECRET), shortcode: sval(MPESA_PAYOUT_SHORTCODE),
      initiatorName, securityCredential: resolveSecurityCredential({ precomputed: precomputedCred, initiatorPassword, certPem }),
      phone, amount, originatorConversationId: originatorId,
      remarks: 'Salary ' + String(slip.name || '').slice(0, 40), occasion: String(slip.periodStart || ''),
      resultUrl: `${callbackBase}/mpesaB2CResult${webhookQs}`, timeoutUrl: `${callbackBase}/mpesaB2CTimeout${webhookQs}`,
      commandId: 'BusinessPayment',
    });
    await db.collection('b2cPayslip').doc(originatorId).set({
      payslipId: slipRef.id, amount, phone, toExpenses: d.toExpenses !== false, conversationId: result.ConversationID || null,
      byUid: request.auth.uid, atMs: Date.now(), name: slip.name || '',
    });
    await slipRef.set({ pendingPayout: { originatorId, amount, phone, atMs: Date.now(), byUid: request.auth.uid, conversationId: result.ConversationID || null } }, { merge: true });
    await db.collection('auditLog').add({ atMs: Date.now(), uid: request.auth.uid, email: request.auth.token.email || null, role: 'administrator', jobTitle: null,
      action: 'salary-mpesa-sent', detail: (slip.name || '') + ' · KSh ' + amount + ' to ' + phone.slice(0, 6) + '***', source: 'server' });
    return { ok: true, amount, message: 'Sent to Safaricom — the payslip is marked paid as soon as M-Pesa confirms (usually within a minute).' };
  } catch (err) {
    logger.error('paySalaryViaMpesa send failed', err);
    await slipRef.set({ pendingPayout: admin.firestore.FieldValue.delete(), payoutError: 'Could not send: ' + String(err && err.message || err).slice(0, 160) }, { merge: true });
    throw new HttpsError('internal', 'M-Pesa did not accept the payment. Nothing was sent — check the number and your M-Pesa balance, then try again.');
  }
});

// Called from mpesaB2CResult / mpesaB2CTimeout: settles a salary payout.
async function settleSalaryPayout(originatorId, ok, info) {
  if (!originatorId) return false;
  const mapRef = db.collection('b2cPayslip').doc(String(originatorId));
  const map = await mapRef.get();
  if (!map.exists) return false;
  const m = map.data();
  const slipRef = db.collection('payslips').doc(m.payslipId);
  await db.runTransaction(async (t) => {
    const s = await t.get(slipRef);
    if (!s.exists) return;
    const p = s.data();
    if (!ok) {
      t.set(slipRef, { pendingPayout: admin.firestore.FieldValue.delete(), payoutError: 'M-Pesa payment failed: ' + String(info.desc || 'unknown reason').slice(0, 160) }, { merge: true });
      return;
    }
    if ((p.payments || []).some((x) => x.originatorId === originatorId)) return; // already applied
    const date = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10); // Nairobi date
    const pay = { amount: m.amount, date, method: 'mpesa', reference: info.receipt || '', byUid: m.byUid, atMs: Date.now(), viaMpesa: true, originatorId, toExpenses: m.toExpenses !== false };
    const paid = (p.paidAmount || 0) + m.amount;
    t.set(slipRef, { payments: (p.payments || []).concat([pay]), paidAmount: paid, status: paid >= (p.net || 0) ? 'paid' : 'partial', paidDate: date, method: 'mpesa',
      reference: pay.reference, pendingPayout: admin.firestore.FieldValue.delete(), payoutError: admin.firestore.FieldValue.delete(), updatedAtMs: Date.now() }, { merge: true });
  });
  await mapRef.set({ settled: ok ? 'paid' : 'failed', settledAtMs: Date.now(), receipt: info.receipt || null }, { merge: true });
  // Employee: in-app notification + payslip email (email needs MAIL_SECRETS on the caller).
  if (ok) await payrollMod.helpers.onPaid(m.payslipId, platform.helpers.mailCreds()).catch((e) => logger.error('payslip notify failed', e));
  await db.collection('auditLog').add({ atMs: Date.now(), uid: m.byUid || null, email: null, role: 'administrator', jobTitle: null,
    action: ok ? 'salary-mpesa-confirmed' : 'salary-mpesa-failed', detail: (m.name || '') + ' · KSh ' + m.amount + (info.receipt ? ' · ' + info.receipt : '') + (ok ? '' : ' · ' + (info.desc || '')), source: 'server' });
  return true;
}

// Bank-account payouts via IntaSend's PesaLink — a second payout rail
// alongside M-Pesa B2C above, for sending to a recipient's actual bank
// account rather than their phone. Confirmed with the exact same Payout
// PIN (verifyPayoutPin) — from the administrator's point of view it's the
// same "send money out" action, just a different destination, so one PIN
// covers both rather than a third thing to set up and remember. See
// functions/intasend.js for the actual IntaSend API calls.
//
// NOTE: the exact field names IntaSend's "bank payout" transaction expects
// (name/account/bank_code/amount/narrative below) come from their written
// docs, not a confirmed live test yet — the first sandbox send should be
// watched closely (Firebase logs + the IntaSend sandbox dashboard) in case
// a field needs adjusting.
const MAX_BANK_PAYOUT_BATCH = 5;
exports.initiateBankPayout = onCall({ secrets: INTASEND_SECRETS, region: 'us-central1' }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in first.');
  }
  if (request.auth.token.role !== 'administrator') {
    throw new HttpsError('permission-denied', 'Only the administrator can send money out.');
  }
  await financeGuard.helpers.assertNotLocked();

  const pin = request.data && request.data.pin != null ? String(request.data.pin) : null;
  if (!pin) throw new HttpsError('invalid-argument', 'Enter your Payout PIN.');

  let recipientsInput = Array.isArray(request.data && request.data.recipients) ? request.data.recipients : null;
  if (!recipientsInput) {
    recipientsInput = [{
      bankCode: request.data && request.data.bankCode,
      accountNumber: request.data && request.data.accountNumber,
      accountName: request.data && request.data.accountName,
      amount: request.data && request.data.amount,
      note: request.data && request.data.note,
    }];
  }
  if (!recipientsInput.length) throw new HttpsError('invalid-argument', 'Add at least one recipient.');
  if (recipientsInput.length > MAX_BANK_PAYOUT_BATCH) {
    throw new HttpsError('invalid-argument', `Send to at most ${MAX_BANK_PAYOUT_BATCH} recipients at a time.`);
  }
  const recipients = recipientsInput.map((r) => ({
    bankCode: String((r && r.bankCode) || '').trim(),
    accountNumber: String((r && r.accountNumber) || '').trim(),
    accountName: String((r && r.accountName) || '').trim().slice(0, 100),
    amount: Number(r && r.amount),
    note: String((r && r.note) || '').slice(0, 100),
  }));
  for (const r of recipients) {
    if (!r.bankCode) throw new HttpsError('invalid-argument', 'Select a bank for every recipient.');
    if (!r.accountNumber) throw new HttpsError('invalid-argument', 'Enter the account number for every recipient.');
    if (!r.accountName) throw new HttpsError('invalid-argument', 'Enter the account name for every recipient.');
    // PESALINK's documented minimum is KES 100, not KES 10 like M-Pesa B2C.
    if (!r.amount || r.amount < 100) throw new HttpsError('invalid-argument', 'Bank transfers need at least KES 100 per recipient.');
  }

  try {
    await financeGuard.helpers.verifyPayoutPin(request.auth.uid, pin);
  } catch (err) {
    await financeGuard.helpers.onFail(request, 'payout-pin', (err && err.message) || 'unknown');
    throw err;
  }
  await financeGuard.helpers.onSuccess(request, 'payout-pin');

  const secretKey = sval(INTASEND_API_SECRET);
  if (!secretKey) {
    throw new HttpsError('failed-precondition', "Bank payouts aren't set up on this deployment yet — add your IntaSend API secret key first.");
  }
  const callbackBase = sval(MPESA_CALLBACK_BASE_URL);
  const webhookKey = requireWebhookKey(INTASEND_WEBHOOK_SECRET, 'INTASEND_WEBHOOK_SECRET');
  const webhookQs = webhookKey ? `?key=${encodeURIComponent(webhookKey)}` : '';

  const transactions = recipients.map((r) => ({
    name: r.accountName,
    account: r.accountNumber,
    bank_code: r.bankCode,
    amount: String(r.amount),
    narrative: r.note || 'Kenokip Farm payout',
  }));

  try {
    const result = await initiateSendMoney({
      secretKey,
      provider: 'PESALINK',
      currency: 'KES',
      country: 'KE',
      transactions,
      requiresApproval: false,
      batchReference: 'kenokip-' + Date.now(),
      callbackUrl: callbackBase ? `${callbackBase}/intasendSendMoneyWebhook${webhookQs}` : undefined,
    });
    return {
      ok: true,
      message: recipients.length === 1
        ? 'Bank payout sent to IntaSend — it will show up here once confirmed.'
        : `${recipients.length} bank payouts sent to IntaSend — they'll show up here once confirmed.`,
      trackingId: result.tracking_id,
      status: result.status,
    };
  } catch (err) {
    logger.error('IntaSend send-money failed', err);
    // Pass IntaSend's own reason through when it gave one (insufficient
    // balance, a rejected account number, …) — this function is
    // administrator-only, and "check your setup" tells them nothing about
    // a problem they can actually fix. Authentication failures stay
    // generic: that's a deployment problem, not something to show in-app.
    if (err && err.intasendDetail && err.intasendCode !== 'authentication_failed') {
      throw new HttpsError('failed-precondition', 'IntaSend: ' + err.intasendDetail);
    }
    throw new HttpsError('internal', 'Could not send that bank payout. Check your IntaSend setup and try again.');
  }
});

// Lets the "Send to bank account" form offer a dropdown of real bank names
// instead of asking the administrator to know a numeric bank_code. Kept
// server-side (rather than calling IntaSend directly from the browser) so
// the secret key never has to reach the client at all.
exports.getBankList = onCall({ secrets: [INTASEND_API_SECRET], region: 'us-central1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  if (request.auth.token.role !== 'administrator') {
    throw new HttpsError('permission-denied', 'Only the administrator can do this.');
  }
  // The bank-codes lookup itself needs no IntaSend credentials at all (per
  // their own docs) — this check is just a feature flag, so the bank list
  // doesn't show up as "available" before bank payouts are actually set up.
  const secretKey = sval(INTASEND_API_SECRET);
  if (!secretKey) {
    throw new HttpsError('failed-precondition', "Bank payouts aren't set up on this deployment yet — add your IntaSend API secret key first.");
  }
  try {
    const data = await getBankCodes({ countryCode: 'ke' });
    return { ok: true, banks: data };
  } catch (err) {
    logger.error('IntaSend bank-codes lookup failed', err);
    throw new HttpsError('internal', 'Could not load the bank list — try again.');
  }
});

// ---- Pay a bank from the Paybill (M-Pesa B2B "Business Pay Bill") -------
// Sends from the farm's own Paybill (the one with B2C/B2B enabled) into a
// bank's M-Pesa paybill, with the bank account number as the account — the
// same thing as Lipa na M-Pesa → Pay Bill on a phone. Administrator only,
// confirmed with the Payout PIN, blocked while Finance is locked, and each
// request is written to b2bPayments *before* it is sent, so a double tap
// can't send the same payment twice. Nothing is counted in Finance until
// Safaricom confirms it (mpesaB2BResult below).
function maskAccount(acct) { const a = String(acct || ''); return a.length <= 4 ? a : '••••' + a.slice(-4); }
exports.payBankViaMpesa = onCall({ secrets: B2C_SECRETS, region: 'us-central1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  if (request.auth.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the administrator can send money out.');
  if (!PAYOUTS_ENABLED) throw new HttpsError('failed-precondition', "Payouts aren't available on this M-Pesa account yet.");
  await financeGuard.helpers.assertNotLocked();
  const d = request.data || {};
  const pin = d.pin != null ? String(d.pin) : null;
  if (!pin) throw new HttpsError('invalid-argument', 'Enter your Payout PIN.');
  const paybill = String(d.paybill || '').replace(/\s+/g, '');
  const account = String(d.account || '').replace(/\s+/g, '').toUpperCase();
  const bankName = String(d.bankName || '').trim().slice(0, 60) || ('Paybill ' + paybill);
  const accountName = String(d.accountName || '').trim().slice(0, 80);
  const note = String(d.note || '').trim().slice(0, 100);
  const amount = Math.round(Number(d.amount));
  if (!/^\d{5,7}$/.test(paybill)) throw new HttpsError('invalid-argument', 'Enter the bank\'s paybill number (5 to 7 digits).');
  if (!/^[A-Z0-9-]{3,20}$/.test(account)) throw new HttpsError('invalid-argument', 'Enter the account number (letters and digits only).');
  if (!amount || amount < 10) throw new HttpsError('invalid-argument', 'Send at least KES 10.');
  if (amount > 250000) throw new HttpsError('invalid-argument', 'Send at most KES 250,000 in one payment.');
  if (paybill === sval(MPESA_PAYOUT_SHORTCODE)) throw new HttpsError('invalid-argument', 'That is the farm\'s own paybill.');

  // Same payment (paybill, account, amount) still waiting on Safaricom? Don't send it twice.
  const recent = await db.collection('b2bPayments').where('paybill', '==', paybill).where('account', '==', account).where('status', '==', 'pending').get().catch(() => null);
  if (recent && recent.docs.some((x) => x.data().amount === amount && Date.now() - (x.data().requestedAtMs || 0) < 3 * 60 * 1000)) {
    throw new HttpsError('already-exists', 'This exact payment was sent a moment ago and is still waiting for Safaricom. Check the list before sending again.');
  }

  try {
    await financeGuard.helpers.verifyPayoutPin(request.auth.uid, pin);
  } catch (err) {
    await financeGuard.helpers.onFail(request, 'payout-pin', (err && err.message) || 'unknown');
    throw err;
  }
  await financeGuard.helpers.onSuccess(request, 'payout-pin');

  const certPem = sval(MPESA_B2C_CERT);
  const precomputedCred = sval(MPESA_SECURITY_CREDENTIAL);
  const initiatorName = sval(MPESA_INITIATOR_NAME);
  const initiatorPassword = sval(MPESA_INITIATOR_PASSWORD);
  if (!initiatorName || !(looksConfigured(precomputedCred) || (certPem && initiatorPassword))) {
    throw new HttpsError('failed-precondition', "M-Pesa payouts aren't set up on this deployment yet — see SETUP-B2C.md.");
  }
  const callbackBase = sval(MPESA_CALLBACK_BASE_URL);
  const webhookKey = requireWebhookKey(MPESA_WEBHOOK_SECRET, 'MPESA_WEBHOOK_SECRET');
  const webhookQs = webhookKey ? `?key=${encodeURIComponent(webhookKey)}` : '';
  const ocid = `KFB2B${Date.now()}${Math.floor(Math.random() * 10000)}`;
  const ref = db.collection('b2bPayments').doc(ocid);
  await ref.set({ paybill, account, accountMasked: maskAccount(account), bankName, accountName, note, amount, status: 'pending', requestedAtMs: Date.now(), requestedBy: request.auth.uid });
  try {
    const result = await b2bPayBill({
      env: sval(MPESA_ENV, 'sandbox'),
      consumerKey: sval(MPESA_PAYOUT_CONSUMER_KEY),
      consumerSecret: sval(MPESA_PAYOUT_CONSUMER_SECRET),
      shortcode: sval(MPESA_PAYOUT_SHORTCODE),
      initiatorName,
      securityCredential: resolveSecurityCredential({ precomputed: precomputedCred, initiatorPassword, certPem }),
      paybill, accountRef: account, amount,
      remarks: note || ('Kenokip Farm to ' + bankName),
      originatorConversationId: ocid,
      resultUrl: `${callbackBase}/mpesaB2BResult${webhookQs}`,
      timeoutUrl: `${callbackBase}/mpesaB2BTimeout${webhookQs}`,
    });
    await ref.set({ conversationId: result.ConversationID || null, originatorConversationId: result.OriginatorConversationID || ocid }, { merge: true });
    return { ok: true, id: ocid, message: 'Sent to Safaricom — ' + bankName + ' ' + maskAccount(account) + '. It shows as paid once M-Pesa confirms (usually within a minute).' };
  } catch (err) {
    logger.error('B2B pay bill failed', err);
    await ref.set({ status: 'failed', resultDesc: (err && err.darajaMessage) || 'Safaricom did not accept the request.', settledAtMs: Date.now() }, { merge: true });
    throw new HttpsError('failed-precondition', 'Safaricom did not accept this payment' + ((err && err.darajaMessage) ? ': ' + err.darajaMessage : '') + '. Check that Business Pay Bill (B2B) is enabled on your paybill.');
  }
});

// Safaricom's answer for a B2B payment. Matched to the b2bPayments record
// by OriginatorConversationID (or ConversationID). On success: marked paid
// with the M-Pesa receipt, the name Safaricom shows for the receiving
// paybill (kept per paybill as "last confirmed as …", so a changed or wrong
// bank paybill shows up), and one Finance withdrawal — once only.
async function findB2BDoc(result) {
  const ocid = String((result && result.OriginatorConversationID) || '');
  if (ocid) { const s = await db.collection('b2bPayments').doc(ocid).get(); if (s.exists) return s.ref; }
  const cid = String((result && result.ConversationID) || '');
  if (cid) { const q = await db.collection('b2bPayments').where('conversationId', '==', cid).limit(1).get(); if (!q.empty) return q.docs[0].ref; }
  return null;
}
exports.mpesaB2BResult = onRequest({ secrets: [MPESA_WEBHOOK_SECRET] }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  try {
    const result = req.body && req.body.Result;
    logger.info('mpesaB2BResult', { code: result && result.ResultCode, desc: result && result.ResultDesc, id: result && result.OriginatorConversationID });
    const ref = await findB2BDoc(result);
    if (!ref) { res.status(200).send('ok'); return; }
    const snap = await ref.get(), p = snap.data() || {};
    if (p.status === 'paid') { res.status(200).send('ok'); return; }
    if (result && Number(result.ResultCode) === 0) {
      const items = (result.ResultParameters && result.ResultParameters.ResultParameter) || [];
      const list = Array.isArray(items) ? items : [items];
      const get = (k) => { const it = list.find((i) => i && i.Key === k); return it ? it.Value : undefined; };
      const receipt = String(result.TransactionID || '');
      const receiverName = get('ReceiverPartyPublicName') ? String(get('ReceiverPartyPublicName')) : null;
      const charges = Number(get('DebitPartyCharges') || 0) || 0;
      const amount = Number(get('Amount') || p.amount || 0);
      await ref.set({ status: 'paid', receipt, receiverName, charges, paidAmount: amount, settledAtMs: Date.now() }, { merge: true });
      if (receiverName && p.paybill) await db.collection('bankPaybillSeen').doc(String(p.paybill)).set({ paybill: p.paybill, name: receiverName, lastAtMs: Date.now() }, { merge: true });
      await addTransactionIfNew({
        id: 'mpesab2b_' + (receipt || ref.id),
        date: new Date().toISOString().slice(0, 10),
        type: 'withdrawal',
        amount: amount + charges,
        note: 'Paid to ' + (p.bankName || 'bank') + ' ' + (p.accountMasked || '') + (p.accountName ? ' (' + p.accountName + ')' : '') + ' via M-Pesa' + (receipt ? ' ' + receipt : '') + (charges ? ', incl. KES ' + charges + ' charges' : ''),
        source: 'mpesa-b2b',
        status: 'approved',
        reviewedBy: 'mpesa-b2b',
        reviewedAt: new Date().toISOString(),
      });
    } else {
      await ref.set({ status: 'failed', resultDesc: String((result && result.ResultDesc) || 'Not completed'), settledAtMs: Date.now() }, { merge: true });
    }
  } catch (err) {
    logger.error('mpesaB2BResult failed', err);
  }
  res.status(200).send('ok');
});
exports.mpesaB2BTimeout = onRequest({ secrets: [MPESA_WEBHOOK_SECRET] }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  try {
    const result = (req.body && req.body.Result) || req.body || {};
    const ref = await findB2BDoc(result);
    if (ref) {
      const p = (await ref.get()).data() || {};
      if (p.status === 'pending') await ref.set({ status: 'failed', resultDesc: 'Timed out at Safaricom — no money was taken. Check the M-Pesa statement before trying again.', settledAtMs: Date.now() }, { merge: true });
    }
  } catch (err) {
    logger.error('mpesaB2BTimeout failed', err);
  }
  res.status(200).send('ok');
});

// ---- Card payment links (IntaSend hosted checkout) ----------------------
// Customers pay by card (or M-Pesa) on IntaSend's own secure page; the app
// only ever holds the PUBLISHABLE key (meta/paymentSettings). The secret
// key stays in Secret Manager. The result arrives on
// intasendCollectionWebhook below, which records the money in Finance and,
// for an invoice, adds the payment to it.
function canTakePayments(auth) {
  const t = (auth && auth.token) || {};
  return t.role === 'administrator' || t.role === 'coadmin' || (t.role === 'employee' && t.jobTitle === 'financial');
}
exports.savePaymentSettings = onCall({ region: 'us-central1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  if (request.auth.token.role !== 'administrator') throw new HttpsError('permission-denied', 'Only the administrator can change payment settings.');
  await require('./accountsec').requireStepUp(request, 'change the card payment settings');
  const key = String((request.data && request.data.intasendPublicKey) || '').trim();
  if (/^ISSecretKey_/i.test(key)) throw new HttpsError('invalid-argument', 'That is the SECRET key — never put it in the app. Use the publishable key (ISPubKey_…).');
  if (key && !/^ISPubKey_(test|live)_[A-Za-z0-9-]{8,}$/.test(key)) throw new HttpsError('invalid-argument', 'That doesn\'t look like an IntaSend publishable key (ISPubKey_live_… or ISPubKey_test_…).');
  await db.collection('meta').doc('paymentSettings').set({ intasendPublicKey: key, cardMode: key.indexOf('_test_') !== -1 ? 'test' : 'live', updatedAtMs: Date.now(), updatedBy: request.auth.uid }, { merge: true });
  return { ok: true };
});
exports.createCardPaymentLink = onCall({ secrets: [MPESA_CALLBACK_BASE_URL], region: 'us-central1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  if (!canTakePayments(request.auth)) throw new HttpsError('permission-denied', 'Only the administrator, co-administrator or Financial Staff can create payment links.');
  const d = request.data || {};
  const amount = Math.round(Number(d.amount));
  if (!amount || amount < 10) throw new HttpsError('invalid-argument', 'The amount must be at least KES 10.');
  if (amount > 1000000) throw new HttpsError('invalid-argument', 'The amount is too large for one link.');
  const purpose = d.purpose === 'invoice' ? 'invoice' : 'sale';
  const incomeId = purpose === 'invoice' ? String(d.incomeId || '').slice(0, 80) : null;
  if (purpose === 'invoice' && !incomeId) throw new HttpsError('invalid-argument', 'Choose the invoice.');
  const category = String(d.category || '').trim().slice(0, 60) || 'Card payments';
  const description = String(d.description || '').trim().slice(0, 120);
  const customerName = String(d.customerName || '').trim().slice(0, 90);
  const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(d.email || '').trim()) ? String(d.email).trim().slice(0, 120) : '';
  const phone = normalizePhone(d.phone) || '';
  const ps = (await db.collection('meta').doc('paymentSettings').get()).data() || {};
  if (!ps.intasendPublicKey) throw new HttpsError('failed-precondition', 'Card payments aren\'t set up yet — the administrator adds the IntaSend publishable key in Finance → Card payments → Settings.');
  const ref = db.collection('cardPayments').doc();
  const apiRef = 'kfcard-' + ref.id;
  const parts = customerName.split(/\s+/).filter(Boolean);
  let checkout;
  try {
    checkout = await createCheckout({
      publicKey: ps.intasendPublicKey, amount, currency: 'KES',
      firstName: parts[0] || '', lastName: parts.slice(1).join(' '), email, phone, apiRef,
      redirectUrl: 'https://kenokipfarm.netlify.app/about.html', host: 'https://kenokipfarm.netlify.app',
    });
  } catch (err) {
    logger.error('IntaSend checkout failed', err);
    throw new HttpsError('failed-precondition', 'IntaSend did not create the link' + (err && err.intasendDetail ? ': ' + err.intasendDetail : '') + '.');
  }
  await ref.set({ apiRef, url: checkout.url, checkoutId: checkout.id || checkout.signature || null, amount, purpose, incomeId, category, description, customerName, email, phone, state: 'PENDING', createdAtMs: Date.now(), createdBy: request.auth.uid });
  return { url: checkout.url, id: ref.id };
});

// Adds one payment to an income record (inside a transaction), wherever
// incomes live (split collection or the farm record). Skips a payment with
// the same id, so a repeated webhook can't add it twice.
async function txAddIncomePayment(t, incomeId, payment) {
  const farmSnap = await t.get(FARM_REF());
  const farm = farmSnap.exists ? farmSnap.data() : {};
  if (moneyStore.isSplit(farm)) {
    const ref = db.collection('incomes').doc(incomeId);
    const s = await t.get(ref);
    if (!s.exists) return false;
    const x = s.data();
    const pays = Array.isArray(x.payments) ? x.payments : [];
    if (pays.some((p) => p.id === payment.id)) return false;
    t.set(ref, { payments: pays.concat([payment]) }, { merge: true });
    return true;
  }
  const incomes = Array.isArray(farm.incomes) ? farm.incomes.slice() : [];
  const i = incomes.findIndex((x) => x.id === incomeId);
  if (i < 0) return false;
  const pays = Array.isArray(incomes[i].payments) ? incomes[i].payments : [];
  if (pays.some((p) => p.id === payment.id)) return false;
  incomes[i] = Object.assign({}, incomes[i], { payments: pays.concat([payment]) });
  t.set(FARM_REF(), { incomes }, { merge: true });
  return true;
}

// IntaSend calls this for collection events (set up in IntaSend →
// Settings → Webhooks, "Collection", with the Challenge set to the same
// value as INTASEND_WEBHOOK_SECRET). Only our own links (api_ref kfcard-…)
// are handled. COMPLETE + KES + at least the asked amount → recorded once.
exports.intasendCollectionWebhook = onRequest({ secrets: [INTASEND_WEBHOOK_SECRET] }, async (req, res) => {
  const configured = sval(INTASEND_WEBHOOK_SECRET);
  const body = req.body || {};
  const provided = String(body.challenge || (req.query && req.query.key) || '');
  if (!configured || !timingSafeStringEqual(provided, configured)) { res.status(403).send('forbidden'); return; }
  try {
    const apiRef = String(body.api_ref || '');
    if (apiRef.indexOf('kfcard-') !== 0) { res.status(200).send('ok'); return; }
    const ref = db.collection('cardPayments').doc(apiRef.slice(7));
    const snap = await ref.get();
    if (!snap.exists) { res.status(200).send('ok'); return; }
    const cp = snap.data();
    if (cp.state === 'COMPLETE') { res.status(200).send('ok'); return; }
    const state = String(body.state || '').toUpperCase();
    const invoiceRef = String(body.invoice_id || '');
    const value = Number(body.value || 0);
    if (state === 'COMPLETE') {
      if (String(body.currency || 'KES').toUpperCase() !== 'KES' || value + 0.001 < Number(cp.amount || 0)) {
        await ref.set({ state: 'CHECK', note: 'Paid ' + (body.currency || '') + ' ' + value + ' — check it against KES ' + cp.amount + ' in IntaSend.', invoiceRef, lastAtMs: Date.now() }, { merge: true });
        res.status(200).send('ok'); return;
      }
      const provider = String(body.provider || '');
      const method = /m-?pesa/i.test(provider) ? 'M-Pesa' : 'Card';
      const today = new Date().toISOString().slice(0, 10);
      if (cp.purpose === 'invoice' && cp.incomeId) {
        await db.runTransaction((t) => txAddIncomePayment(t, cp.incomeId, { id: 'pay_is_' + invoiceRef, date: today, amount: Number(cp.amount), method, note: 'IntaSend ' + invoiceRef }));
      }
      await addTransactionIfNew({
        id: 'intasendcard_' + invoiceRef,
        date: today,
        type: 'deposit',
        amount: Number(cp.amount),
        category: cp.category || 'Card payments',
        note: (method === 'Card' ? 'Card payment' : 'M-Pesa payment') + ' via IntaSend' + (cp.customerName ? ' from ' + cp.customerName : '') + (cp.description ? ' — ' + cp.description : '') + ' (' + invoiceRef + ')',
        noIncome: cp.purpose === 'invoice',
        source: 'intasend-card',
        status: 'approved',
        reviewedBy: 'intasend',
        reviewedAt: new Date().toISOString(),
      });
      const cardInfo = body.card_info || {};
      await ref.set({ state: 'COMPLETE', invoiceRef, provider, netAmount: body.net_amount != null ? Number(body.net_amount) : null, charges: body.charges != null ? Number(body.charges) : null, cardType: cardInfo.type || cardInfo.brand || null, paidAtMs: Date.now() }, { merge: true });
    } else if (state === 'FAILED' || state === 'CANCELED' || state === 'CANCELLED') {
      await ref.set({ state: state === 'FAILED' ? 'FAILED' : 'CANCELED', invoiceRef, note: String(body.failed_reason || '').slice(0, 200), lastAtMs: Date.now() }, { merge: true });
    } else {
      await ref.set({ lastState: state, invoiceRef, lastAtMs: Date.now() }, { merge: true });
    }
  } catch (err) {
    logger.error('intasendCollectionWebhook failed', err);
  }
  res.status(200).send('ok');
});

// IntaSend calls this once a send-money batch finishes — success, partial,
// or failure (see callback_url on the initiate call above). Same shared-
// secret-in-the-URL pattern as the M-Pesa webhooks (checkWebhookSecret),
// just checked against INTASEND_WEBHOOK_SECRET instead of
// MPESA_WEBHOOK_SECRET, since these are two unrelated secrets for two
// unrelated providers.
//
// NOTE: the exact payload shape below (a `transactions` array with
// status/amount/account/provider_reference fields) is inferred from
// IntaSend's status-endpoint docs, not a confirmed real webhook delivery
// yet. The raw body is logged unconditionally on every call specifically
// so the first real sandbox payout's actual payload can be read from
// Firebase logs and this parsing adjusted if it doesn't match.
exports.intasendSendMoneyWebhook = onRequest({ secrets: [INTASEND_WEBHOOK_SECRET] }, async (req, res) => {
  const configured = sval(INTASEND_WEBHOOK_SECRET);
  const provided = String((req.query && req.query.key) || '');
  if (!configured || !timingSafeStringEqual(provided, configured)) {
    logger.warn(configured ? 'IntaSend webhook called with a missing/incorrect key' : 'INTASEND_WEBHOOK_SECRET is not set — refusing IntaSend callback');
    res.status(403).send('forbidden');
    return;
  }
  logger.info('intasendSendMoneyWebhook payload', req.body);
  try {
    const body = req.body || {};
    const txns = Array.isArray(body.transactions) ? body.transactions : [];
    for (const t of txns) {
      const state = String((t && (t.status || t.state)) || '').toUpperCase();
      if (state !== 'COMPLETE' && state !== 'SUCCESS' && state !== 'SUCCESSFUL') continue;
      const amount = Number((t && t.amount) || 0);
      const ref = (t && (t.provider_reference || t.reference || t.transaction_id)) || (body.tracking_id || Date.now());
      await addTransactionIfNew({
        id: 'intasend_' + ref,
        date: new Date().toISOString().slice(0, 10),
        type: 'withdrawal',
        amount,
        note: 'Sent via kenokipfarm (bank transfer' + (t && t.account ? ', to ' + t.account : '') + ')',
        source: 'intasend-bank',
        status: 'approved',
        reviewedBy: 'intasend-bank',
        reviewedAt: new Date().toISOString(),
      });
    }
  } catch (err) {
    logger.error('intasendSendMoneyWebhook error', err);
  }
  res.status(200).send('ok');
});

// Safaricom calls this once a B2C payout finishes processing, successfully
// or not. Only a genuinely successful result (ResultCode 0) gets logged as
// an approved withdrawal — same principle as deposits: nothing is counted
// until Safaricom itself confirms it.
exports.mpesaB2CResult = onRequest({ secrets: [MPESA_WEBHOOK_SECRET].concat(platform.helpers.MAIL_SECRETS) }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  try {
    const result = req.body && req.body.Result;
    const isSalary = result ? await db.collection('b2cPayslip').doc(String(result.OriginatorConversationID || '-')).get().then((x) => x.exists).catch(() => false) : false;
    if (result && result.ResultCode === 0) {
      const items = (result.ResultParameters && result.ResultParameters.ResultParameter) || [];
      const get = (name) => { const it = items.find((i) => i.Key === name); return it ? it.Value : undefined; };
      const amount = Number(get('TransactionAmount') || 0);
      const receipt = get('TransactionReceipt');
      const recipientName = get('ReceiverPartyPublicName');
      if (isSalary) await settleSalaryPayout(result.OriginatorConversationID, true, { receipt }).catch((e) => logger.error('settleSalaryPayout failed', e));
      await addTransactionIfNew({
        id: 'mpesab2c_' + (receipt || result.ConversationID || Date.now()),
        date: new Date().toISOString().slice(0, 10),
        type: 'withdrawal',
        amount,
        note: (isSalary ? 'Salary payment' : 'Sent via kenokipfarm') + ' (M-Pesa' + (receipt ? ' ' + receipt : '') + (recipientName ? ', to ' + recipientName : '') + ')',
        source: 'mpesa-b2c',
        status: 'approved',
        reviewedBy: 'mpesa-b2c',
        reviewedAt: new Date().toISOString(),
      });
    } else {
      logger.info('B2C payout not completed: ' + (result && result.ResultDesc));
      if (isSalary) await settleSalaryPayout(result.OriginatorConversationID, false, { desc: result.ResultDesc }).catch((e) => logger.error('settleSalaryPayout failed', e));
    }
  } catch (err) {
    logger.error('mpesaB2CResult error', err);
  }
  res.status(200).send('ok');
});

// Safaricom calls this instead of mpesaB2CResult if the request timed out
// before it could even be processed — nothing to log, just acknowledge it.
exports.mpesaB2CTimeout = onRequest({ secrets: [MPESA_WEBHOOK_SECRET].concat(platform.helpers.MAIL_SECRETS) }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  logger.info('B2C payout timed out', req.body);
  const r = req.body && req.body.Result;
  if (r && r.OriginatorConversationID) await settleSalaryPayout(r.OriginatorConversationID, false, { desc: 'Safaricom timed out — the money was not sent' }).catch(() => {});
  res.status(200).send('ok');
});

// Safaricom asks this before accepting any direct payment into the till —
// return 0 to accept. Add checks here later if you ever want to reject
// something (e.g. cap a single payment amount).
//
// These two C2B URLs (this one and c2bConfirmation below) are registered
// with Safaricom once, up front — via `npm run register-c2b`, not built
// fresh on every request the way the STK/B2C ones above are — so the
// `?key=...` here only takes effect once you've re-run that registration
// script after setting MPESA_WEBHOOK_SECRET. See SETUP-SECURITY.md.
exports.c2bValidation = onRequest({ secrets: [MPESA_WEBHOOK_SECRET] }, async (req, res) => {
  const ok = webhookKeyMatches(req);
  await logC2BCall('c2bValidation', req, ok);
  if (!ok) {
    logger.warn('Webhook called with a missing/incorrect key', { path: req.path });
    res.status(403).send('forbidden');
    return;
  }
  res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

// Which real account a C2B call landed on. Safaricom includes the actual
// receiving shortcode as BusinessShortCode on every C2B Validation/
// Confirmation call, so — unlike STK Push's callback, which carries no
// shortcode at all and needed the `?acct=...` query-param workaround in
// mpesaStkCallback above — C2B can tell Till and Paybill apart directly
// from the payload itself. Anything that doesn't match the Paybill's
// registered shortcode defaults to 'till', matching every C2B payment ever
// received before the Paybill could receive them at all.
function classifyC2BShortcode(businessShortCode) {
  const code = String(businessShortCode || '').trim();
  const payoutCode = sval(MPESA_PAYOUT_SHORTCODE);
  if (code && payoutCode && code === payoutCode) return 'paybill';
  return 'till';
}

// Safaricom calls this automatically whenever someone pays the Till or
// Paybill directly from their own phone (not through our STK push flow
// above) — assuming both have had their C2B URLs registered via
// `npm run register-c2b` / `npm run register-c2b-paybill` (see
// SETUP-MPESA.md). For the Till, we default every payment to an egg sale,
// since that's what the Till is mainly used for: dividing the amount by the
// same per-egg price the app itself uses (EGG_UNIT_VALUE_KSH) gives an egg
// count, which becomes both the note and the linked Income's category. A
// Paybill payment isn't assumed to be any particular product — it's logged
// as plain income with no forced category, since the Paybill has no single
// "usual" reason customers would pay it directly the way the Till does.
// Either way, the user can still edit the category/note/count afterwards on
// the Income page — this is only the default.
exports.c2bConfirmation = onRequest({ secrets: [MPESA_WEBHOOK_SECRET, MPESA_PAYOUT_SHORTCODE] }, async (req, res) => {
  const ok = webhookKeyMatches(req);
  await logC2BCall('c2bConfirmation', req, ok);
  if (!ok) {
    logger.warn('Webhook called with a missing/incorrect key', { path: req.path });
    res.status(403).send('forbidden');
    return;
  }
  try {
    const b = resolveC2BBody(req).body;
    const acct = classifyC2BShortcode(b.BusinessShortCode);
    const payer = [b.FirstName, b.MiddleName, b.LastName].filter(Boolean).join(' ');
    const amount = Number(b.TransAmount || 0);
    const who = payer || b.MSISDN || 'a customer';
    if (acct === 'paybill') {
      await addTransactionIfNew({
        id: 'c2b_' + (b.TransID || Date.now()),
        date: isoDateFromMpesaTimestamp(b.TransTime) || new Date().toISOString().slice(0, 10),
        type: 'deposit',
        amount: amount,
        note: 'Received from ' + who + ' via Paybill (M-Pesa' + (b.TransID ? ' ' + b.TransID : '') + ')',
        source: 'mpesa-c2b-paybill',
      });
    } else {
      const eggsCount = Math.max(0, Math.round(amount / EGG_UNIT_VALUE_KSH));
      await addTransactionIfNew({
        id: 'c2b_' + (b.TransID || Date.now()),
        date: isoDateFromMpesaTimestamp(b.TransTime) || new Date().toISOString().slice(0, 10),
        type: 'deposit',
        amount: amount,
        category: 'Egg Sales',
        note: eggsCount + (eggsCount === 1 ? ' egg' : ' eggs') + ' — from ' + who + ' via Till',
        source: 'mpesa-c2b',
      });
    }
  } catch (err) {
    logger.error('c2bConfirmation error', err);
  }
  res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

// ---------------------------------------------------------------------
// Account Balance, Transaction Status, Dynamic QR
//
// Account Balance and Transaction Status are both "Initiator APIs" — same
// credential shape as B2C (initiator name + encrypted security credential)
// and the same async shape (this call only gets Safaricom to *accept* the
// request; the real answer lands a few seconds later at a ResultURL
// webhook). So each one writes a small "pending" doc to mpesaQueries/{id}
// first, keyed by the ConversationID Safaricom hands back, and the webhook
// below fills in the actual result on that same doc once it arrives — the
// app's Finance page just listens to that doc in real time, the same way
// it already listens to the Finance ledger itself.
//
// Dynamic QR is the odd one out: a plain synchronous request that only
// needs the ordinary Consumer Key/Secret (no Initiator setup at all), so it
// just returns the QR image straight back to the caller — nothing to
// store, nothing to wait for.

function extractResultParams(result) {
  const items = (result.ResultParameters && result.ResultParameters.ResultParameter) || [];
  const out = {};
  items.forEach((it) => { if (it && it.Key) out[it.Key] = it.Value; });
  return out;
}

// Safaricom's AccountBalance result packs every sub-account (Working
// Account, Utility Account, etc.) into ONE string, "&"-separated per
// account and "|"-separated within an account:
//   "Working Account|KES|1234.00|1234.00|0.00|0.00&Float Account|KES|..."
// (Account Name | Currency | Total | Available | Reserved | Uncleared).
// Rather than assume Safaricom will never add/reorder fields, this keeps
// the raw string too, so nothing is ever hidden even if parsing below
// misses a case.
function parseAccountBalanceString(raw) {
  const accounts = String(raw || '').split('&').map((chunk) => {
    const parts = chunk.split('|');
    return { name: parts[0] || '', currency: parts[1] || '', total: parts[2] || '', available: parts[3] || '' };
  }).filter((a) => a.name);
  // The account that actually holds received-but-unwithdrawn till funds is
  // "Merchant Account" (Buy Goods tills, like this one) or "Utility Account"
  // (Paybills) — per Safaricom's own docs, "Working" is a separate
  // pre-withdrawal staging account that sits at 0.00 except during an
  // actual withdrawal, so checking it first always showed KES 0.00
  // regardless of real takings. This checks Merchant/Utility first instead.
  const primary = accounts.find((a) => /merchant/i.test(a.name)) ||
                  accounts.find((a) => /utility/i.test(a.name)) ||
                  accounts.find((a) => /working/i.test(a.name)) ||
                  accounts[0];
  return {
    accounts,
    workingAccountBalance: primary ? (primary.available || primary.total) : null,
    workingAccountCurrency: primary ? primary.currency : null,
    workingAccountName: primary ? primary.name : null,
  };
}

exports.checkAccountBalance = onCall({ secrets: B2C_SECRETS, region: 'us-central1' }, async (request) => {
  const auth = requireAdminLevelRole(request);
  const certPem = sval(MPESA_B2C_CERT);
  const precomputedCred = sval(MPESA_SECURITY_CREDENTIAL);
  const initiatorName = sval(MPESA_INITIATOR_NAME);
  const initiatorPassword = sval(MPESA_INITIATOR_PASSWORD);
  const haveCredentialSource = looksConfigured(precomputedCred) || (certPem && initiatorPassword);
  if (!initiatorName || !haveCredentialSource) {
    throw new HttpsError('failed-precondition', "This needs the same Initiator setup as B2C ('Send via M-Pesa') — see SETUP-B2C.md.");
  }
  const callbackBase = sval(MPESA_CALLBACK_BASE_URL);
  const webhookKey = requireWebhookKey(MPESA_WEBHOOK_SECRET, 'MPESA_WEBHOOK_SECRET');
  const webhookQs = webhookKey ? `?key=${encodeURIComponent(webhookKey)}` : '';
  try {
    const securityCredential = resolveSecurityCredential({ precomputed: precomputedCred, initiatorPassword, certPem });
    const result = await accountBalanceQuery({
      env: sval(MPESA_ENV, 'sandbox'),
      consumerKey: sval(MPESA_PAYOUT_CONSUMER_KEY),
      consumerSecret: sval(MPESA_PAYOUT_CONSUMER_SECRET),
      shortcode: sval(MPESA_PAYOUT_SHORTCODE),
      initiatorName, securityCredential,
      resultUrl: `${callbackBase}/mpesaAccountBalanceResult${webhookQs}`,
      timeoutUrl: `${callbackBase}/mpesaAccountBalanceTimeout${webhookQs}`,
    });
    const conversationId = result.ConversationID;
    await markQueryPending(conversationId, {
      type: 'balance',
      requestedBy: auth.uid,
      requestedAt: new Date().toISOString(),
    });
    return { ok: true, conversationId };
  } catch (err) {
    logger.error('Account balance query failed', err);
    throw new HttpsError('internal', 'Could not reach M-Pesa. Try again in a moment.');
  }
});

exports.mpesaAccountBalanceResult = onRequest({ secrets: [MPESA_WEBHOOK_SECRET] }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  try {
    const result = req.body && req.body.Result;
    const conversationId = result && result.ConversationID;
    if (conversationId) {
      if (result.ResultCode === 0) {
        const params = extractResultParams(result);
        const parsed = parseAccountBalanceString(params.AccountBalance);
        await MPESA_QUERIES_REF().doc(conversationId).set({
          status: 'done',
          resultCode: 0,
          resultDesc: result.ResultDesc,
          raw: params.AccountBalance || null,
          accounts: parsed.accounts,
          workingAccountBalance: parsed.workingAccountBalance,
          workingAccountCurrency: parsed.workingAccountCurrency,
          workingAccountName: parsed.workingAccountName,
          completedAt: new Date().toISOString(),
        }, { merge: true });
      } else {
        await MPESA_QUERIES_REF().doc(conversationId).set({
          status: 'failed',
          resultCode: result.ResultCode,
          resultDesc: result.ResultDesc,
          completedAt: new Date().toISOString(),
        }, { merge: true });
      }
    }
  } catch (err) {
    logger.error('mpesaAccountBalanceResult error', err);
  }
  res.status(200).send('ok');
});

exports.mpesaAccountBalanceTimeout = onRequest({ secrets: [MPESA_WEBHOOK_SECRET] }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  logger.info('Account balance query timed out', req.body);
  res.status(200).send('ok');
});

exports.checkTransactionStatus = onCall({ secrets: B2C_SECRETS, region: 'us-central1' }, async (request) => {
  const auth = requireAdminLevelRole(request);
  const transactionId = String((request.data && request.data.transactionId) || '').trim().toUpperCase();
  if (!transactionId || !/^[A-Z0-9]{6,15}$/.test(transactionId)) {
    throw new HttpsError('invalid-argument', 'Enter a valid M-Pesa receipt code, e.g. OEI2AK4Q16.');
  }
  const certPem = sval(MPESA_B2C_CERT);
  const precomputedCred = sval(MPESA_SECURITY_CREDENTIAL);
  const initiatorName = sval(MPESA_INITIATOR_NAME);
  const initiatorPassword = sval(MPESA_INITIATOR_PASSWORD);
  const haveCredentialSource = looksConfigured(precomputedCred) || (certPem && initiatorPassword);
  if (!initiatorName || !haveCredentialSource) {
    throw new HttpsError('failed-precondition', "This needs the same Initiator setup as B2C ('Send via M-Pesa') — see SETUP-B2C.md.");
  }
  const callbackBase = sval(MPESA_CALLBACK_BASE_URL);
  const webhookKey = requireWebhookKey(MPESA_WEBHOOK_SECRET, 'MPESA_WEBHOOK_SECRET');
  const webhookQs = webhookKey ? `?key=${encodeURIComponent(webhookKey)}` : '';
  try {
    const securityCredential = resolveSecurityCredential({ precomputed: precomputedCred, initiatorPassword, certPem });
    const result = await transactionStatusQuery({
      env: sval(MPESA_ENV, 'sandbox'),
      consumerKey: sval(MPESA_PAYOUT_CONSUMER_KEY),
      consumerSecret: sval(MPESA_PAYOUT_CONSUMER_SECRET),
      shortcode: sval(MPESA_PAYOUT_SHORTCODE),
      initiatorName, securityCredential, transactionId,
      resultUrl: `${callbackBase}/mpesaTransactionStatusResult${webhookQs}`,
      timeoutUrl: `${callbackBase}/mpesaTransactionStatusTimeout${webhookQs}`,
    });
    const conversationId = result.ConversationID;
    await markQueryPending(conversationId, {
      type: 'txnstatus',
      transactionId,
      requestedBy: auth.uid,
      requestedAt: new Date().toISOString(),
    });
    return { ok: true, conversationId };
  } catch (err) {
    logger.error('Transaction status query failed', err);
    throw new HttpsError('internal', 'Could not reach M-Pesa. Try again in a moment.');
  }
});

exports.mpesaTransactionStatusResult = onRequest({ secrets: [MPESA_WEBHOOK_SECRET] }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  try {
    const result = req.body && req.body.Result;
    const conversationId = result && result.ConversationID;
    if (conversationId) {
      if (result.ResultCode === 0) {
        const params = extractResultParams(result);
        await MPESA_QUERIES_REF().doc(conversationId).set({
          status: 'done',
          resultCode: 0,
          resultDesc: result.ResultDesc,
          transactionStatus: params.TransactionStatus || params.Result || null,
          amount: params.Amount || params.TransactionAmount || null,
          finalisedTime: params.FinalisedTime || null,
          receiverPartyPublicName: params.ReceiverPartyPublicName || null,
          completedAt: new Date().toISOString(),
        }, { merge: true });
      } else {
        await MPESA_QUERIES_REF().doc(conversationId).set({
          status: 'failed',
          resultCode: result.ResultCode,
          resultDesc: result.ResultDesc,
          completedAt: new Date().toISOString(),
        }, { merge: true });
      }
    }
  } catch (err) {
    logger.error('mpesaTransactionStatusResult error', err);
  }
  res.status(200).send('ok');
});

exports.mpesaTransactionStatusTimeout = onRequest({ secrets: [MPESA_WEBHOOK_SECRET] }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  logger.info('Transaction status query timed out', req.body);
  res.status(200).send('ok');
});

exports.generateDynamicQR = onCall({ secrets: ALL_SECRETS, region: 'us-central1' }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const role = request.auth.token.role;
  const isFinancialStaff = role === 'employee' && request.auth.token.jobTitle === 'financial';
  if (role !== 'administrator' && role !== 'coadmin' && !isFinancialStaff) {
    throw new HttpsError('permission-denied', 'Only the administrator, co-administrator, or financial staff can generate a payment QR code.');
  }
  const amount = Number(request.data && request.data.amount) || 0;
  if (amount < 0) throw new HttpsError('invalid-argument', 'Enter a valid amount, or leave it blank for the customer to type their own.');
  const accountType = sval(MPESA_ACCOUNT_TYPE, 'till');
  try {
    const data = await dynamicQR({
      env: sval(MPESA_ENV, 'sandbox'),
      consumerKey: sval(MPESA_CONSUMER_KEY),
      consumerSecret: sval(MPESA_CONSUMER_SECRET),
      merchantName: 'Kenokip Farm',
      refNo: 'KenokipFarm',
      amount,
      trxCode: accountType === 'paybill' ? 'PB' : 'BG',
      cpi: sval(MPESA_STORE_NUMBER) || sval(MPESA_SHORTCODE),
      size: '300',
    });
    return { ok: true, qrCode: data.QRCode, requestId: data.RequestID };
  } catch (err) {
    logger.error('Dynamic QR generation failed', err);
    throw new HttpsError('internal', 'Could not generate the QR code. Try again in a moment.');
  }
});

/* =====================================================================
   INSTALLATION ORDERS & LICENSING
   =====================================================================
   A completely separate concern from everything above: this is YOUR
   (the developer's) own business of selling installations of this app
   to other farms, not any one farm's own operations. A prospective
   farmer fills out order.html (public, no sign-in) -> you review it and
   set a price in order-admin.html (sign in with your own account,
   kenokip.work@gmail.com — see OWNER_EMAIL below) -> the farmer pays
   via the SAME Till your own farm already collects on, from order.html
   -> once paid in full, a license key is generated -> that key goes into
   the new farm's farm.config.js (as `licenseKey`) -> app.js checks it on
   load (checkLicense below) and shows a "payment required" screen
   instead of the app if it's ever not active.

   Kenokip Farm's own farm.config.js has no licenseKey at all, so none of
   this is ever consulted for it — zero behavior change for the farm
   you're already running. See HOW-TO-SELL-INSTALLATIONS.md.

   Money collected here does NOT touch the `finance`/`farms` collections
   above — it's tracked in its own `installOrders` collection so it never
   mixes with any farm's own Finance records.
   ===================================================================== */

const ORDERS_REF = () => db.collection('installOrders');
const PENDING_ORDER_PAYMENTS_REF = () => db.collection('pendingOrderPayments');

// Only this account can manage orders/pricing. Must match the email you
// actually sign in with on order-admin.html (the same Firebase Auth
// project your farm app already uses) — change this if that's ever not
// kenokip.work@gmail.com.
const OWNER_EMAIL = 'kenokip.work@gmail.com';
function requireOwner(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const email = String((request.auth.token && request.auth.token.email) || '').toLowerCase();
  if (email !== OWNER_EMAIL) {
    throw new HttpsError('permission-denied', 'Only the app owner can do this.');
  }
  return request.auth;
}

function randomLicenseKey() {
  // Not a secret the way MPESA_* are — it's handed to the paying customer
  // on purpose, to put in their own farm.config.js. Just needs to be hard
  // to guess, not cryptographically hidden.
  return require('crypto').randomBytes(9).toString('base64url');
}

// Step 1 — the public order.html form. No auth (a prospective farmer has
// no account yet), so this only ever WRITES a new order; it can't read or
// change anyone else's.
exports.submitInstallRequest = onCall({ region: 'us-central1', appCheckPages: true }, async (request) => {
  const d = request.data || {};
  const farmName = String(d.farmName || '').trim();
  const contactName = String(d.contactName || '').trim();
  const phone = normalizePhone(d.phone);
  const email = String(d.email || '').trim();
  const hasTechExpert = !!d.hasTechExpert;
  const notes = String(d.notes || '').trim().slice(0, 1000);
  if (!farmName || !contactName) throw new HttpsError('invalid-argument', 'Farm name and contact name are required.');
  if (!phone) throw new HttpsError('invalid-argument', 'Enter a valid Safaricom number, e.g. 0712345678.');
  const ref = await ORDERS_REF().add({
    farmName, contactName, phone, email, hasTechExpert, notes,
    status: 'new',
    feeTotal: 0, feeDeposit: 0, amountPaid: 0,
    licenseKey: null,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  return { ok: true, orderId: ref.id };
});

// Step 2 (order.html, using the link/orderId you send the farmer back) —
// the public-safe view of one order: enough to show them what's owed and
// let them pay, nothing more. orderId is a random Firestore document id,
// not a guessable sequence, so knowing it is treated as "this is yours to
// view" the same way a knowing a receipt link is elsewhere in this app.
exports.getInstallOrder = onCall({ region: 'us-central1', appCheckPages: true }, async (request) => {
  const orderId = String((request.data && request.data.orderId) || '').trim();
  if (!orderId) throw new HttpsError('invalid-argument', 'Missing order id.');
  const snap = await ORDERS_REF().doc(orderId).get();
  if (!snap.exists) throw new HttpsError('not-found', 'Order not found.');
  const o = snap.data();
  const amountDue = o.status === 'paid_in_full' || o.status === 'installed'
    ? 0
    : (o.feeDeposit > 0 && o.amountPaid < o.feeDeposit ? o.feeDeposit - o.amountPaid : o.feeTotal - o.amountPaid);
  return {
    farmName: o.farmName, status: o.status, hasTechExpert: o.hasTechExpert,
    feeTotal: o.feeTotal, feeDeposit: o.feeDeposit, amountPaid: o.amountPaid,
    amountDue: Math.max(0, amountDue),
    licenseKey: (o.status === 'paid_in_full' || o.status === 'installed') ? o.licenseKey : null,
  };
});

// Step 3 (order.html's "Pay now" button) — always charges whatever is
// currently owed (the deposit first if one's set and not yet met,
// otherwise the remaining balance), so the farmer never has to pick a
// "phase" themselves. Uses the SAME Till credentials/account your own
// farm's deposits use — see DEPOSIT_SECRETS above.
exports.payOrderFee = onCall({ secrets: DEPOSIT_SECRETS, region: 'us-central1', appCheckPages: true }, async (request) => {
  const orderId = String((request.data && request.data.orderId) || '').trim();
  const phone = normalizePhone(request.data && request.data.phone);
  if (!orderId) throw new HttpsError('invalid-argument', 'Missing order id.');
  if (!phone) throw new HttpsError('invalid-argument', 'Enter a valid Safaricom number, e.g. 0712345678.');
  const ref = ORDERS_REF().doc(orderId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Order not found.');
  const o = snap.data();
  if (o.status === 'cancelled') {
    throw new HttpsError('failed-precondition', 'This order has been cancelled.');
  }
  if (o.status === 'new' || !o.feeTotal) {
    throw new HttpsError('failed-precondition', 'This order has not been priced yet — check back once you hear from us.');
  }
  if (o.status === 'paid_in_full' || o.status === 'installed') {
    throw new HttpsError('failed-precondition', 'This order is already paid in full.');
  }
  const amount = o.feeDeposit > 0 && o.amountPaid < o.feeDeposit ? o.feeDeposit - o.amountPaid : o.feeTotal - o.amountPaid;
  if (!(amount > 0)) throw new HttpsError('failed-precondition', 'Nothing currently owed on this order.');

  const webhookKey = requireWebhookKey(MPESA_WEBHOOK_SECRET, 'MPESA_WEBHOOK_SECRET');
  const callbackUrl = `${sval(MPESA_CALLBACK_BASE_URL)}/mpesaStkCallback?acct=till` + (webhookKey ? `&key=${encodeURIComponent(webhookKey)}` : '');
  try {
    const result = await stkPush({
      env: sval(MPESA_ENV, 'sandbox'),
      consumerKey: sval(MPESA_CONSUMER_KEY),
      consumerSecret: sval(MPESA_CONSUMER_SECRET),
      shortcode: sval(MPESA_SHORTCODE),
      storeNumber: sval(MPESA_STORE_NUMBER),
      passkey: sval(MPESA_PASSKEY),
      accountType: sval(MPESA_ACCOUNT_TYPE, 'till'),
      phone, amount,
      callbackUrl,
      accountRef: 'KenokipFarmOrder',
      description: 'Kenokip Farm app installation fee',
    });
    await PENDING_ORDER_PAYMENTS_REF().doc(result.CheckoutRequestID).set({
      orderId, amount, createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { ok: true, message: 'Check ' + phone + ' now — enter your M-Pesa PIN there to complete the payment.' };
  } catch (err) {
    logger.error('Order STK push failed', err, { orderId });
    throw new HttpsError('internal', 'Could not reach M-Pesa. Try again in a moment.');
  }
});

// Step 4 (order-admin.html) — the owner reviews a request and sets what
// it costs. Setting feeDeposit equal to feeTotal (or leaving it 0, same
// effect) means the very first payment already completes the order —
// the right shape for a farmer with their own tech expert, who's paying
// in full upfront rather than booking a guided install.
exports.adminSetOrderFee = onCall({ region: 'us-central1', appCheckPages: true, secrets: ORDER_NOTIFICATION_SECRETS }, async (request) => {
  requireOwner(request);
  const orderId = String((request.data && request.data.orderId) || '').trim();
  const feeTotal = Number(request.data && request.data.feeTotal) || 0;
  const feeDeposit = Number(request.data && request.data.feeDeposit) || 0;
  if (!orderId) throw new HttpsError('invalid-argument', 'Missing order id.');
  if (feeTotal <= 0) throw new HttpsError('invalid-argument', 'Enter a valid total fee.');
  if (feeDeposit < 0 || feeDeposit > feeTotal) throw new HttpsError('invalid-argument', 'Deposit must be between 0 and the total fee.');
  const ref = ORDERS_REF().doc(orderId);
  await ref.set({ feeTotal, feeDeposit, status: 'quoted' }, { merge: true });
  const snap = await ref.get();
  if (snap.exists) await sendOrderNotification(snap.data(), orderId, 'quoted', {});
  return { ok: true };
});

// Owner-only edit of the farmer-supplied contact details — for fixing a
// typo'd phone/email or updating notes after a request was already
// submitted. Deliberately does NOT touch feeTotal/feeDeposit/status/
// amountPaid/licenseKey — those stay behind their own dedicated functions
// above/below so every money-affecting path stays narrow and auditable.
exports.adminUpdateOrderDetails = onCall({ region: 'us-central1', appCheckPages: true }, async (request) => {
  requireOwner(request);
  const d = request.data || {};
  const orderId = String(d.orderId || '').trim();
  if (!orderId) throw new HttpsError('invalid-argument', 'Missing order id.');
  const update = {};
  if (d.farmName !== undefined) update.farmName = String(d.farmName).trim().slice(0, 80);
  if (d.contactName !== undefined) update.contactName = String(d.contactName).trim().slice(0, 80);
  if (d.phone !== undefined) {
    const phone = normalizePhone(d.phone);
    if (!phone) throw new HttpsError('invalid-argument', 'Enter a valid Safaricom number, e.g. 0712345678.');
    update.phone = phone;
  }
  if (d.email !== undefined) update.email = String(d.email).trim().slice(0, 200);
  if (d.notes !== undefined) update.notes = String(d.notes).trim().slice(0, 1000);
  if (d.hasTechExpert !== undefined) update.hasTechExpert = !!d.hasTechExpert;
  if (!Object.keys(update).length) throw new HttpsError('invalid-argument', 'Nothing to update.');
  const ref = ORDERS_REF().doc(orderId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Order not found.');
  await ref.set(update, { merge: true });
  return { ok: true };
});

// New 'cancelled' status — closes out a request that won't go ahead
// (farmer backed out, duplicate request, etc). checkLicense below only
// ever treats 'paid_in_full'/'installed' orders as active, so cancelling
// an order immediately revokes its license even if one was already
// issued — nothing extra needed there.
exports.adminCancelOrder = onCall({ region: 'us-central1', appCheckPages: true, secrets: ORDER_NOTIFICATION_SECRETS }, async (request) => {
  requireOwner(request);
  const orderId = String((request.data && request.data.orderId) || '').trim();
  const reason = String((request.data && request.data.reason) || '').trim().slice(0, 500);
  if (!orderId) throw new HttpsError('invalid-argument', 'Missing order id.');
  const ref = ORDERS_REF().doc(orderId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Order not found.');
  if (snap.data().status === 'cancelled') throw new HttpsError('failed-precondition', 'This order is already cancelled.');
  await ref.set({
    status: 'cancelled',
    cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
    cancelReason: reason,
  }, { merge: true });
  const after = await ref.get();
  await sendOrderNotification(after.data(), orderId, 'cancelled', { reason });
  return { ok: true };
});

// Bookkeeping only — M-Pesa has no simple small-business API to actually
// reverse a Till payment, so this just records that a refund happened and
// adjusts amountPaid/status to match what you've already sent back by hand
// (M-Pesa Send Money, cash, etc). It does NOT move any real money itself.
exports.adminRecordRefund = onCall({ region: 'us-central1', appCheckPages: true, secrets: ORDER_NOTIFICATION_SECRETS }, async (request) => {
  requireOwner(request);
  const orderId = String((request.data && request.data.orderId) || '').trim();
  const amount = Number(request.data && request.data.amount) || 0;
  const note = String((request.data && request.data.note) || '').trim().slice(0, 500);
  if (!orderId) throw new HttpsError('invalid-argument', 'Missing order id.');
  if (!(amount > 0)) throw new HttpsError('invalid-argument', 'Enter a valid refund amount.');
  const ref = ORDERS_REF().doc(orderId);
  let afterData = null;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new HttpsError('not-found', 'Order not found.');
    const o = snap.data() || {};
    const amountPaid = Math.max(0, (Number(o.amountPaid) || 0) - amount);
    const feeTotal = Number(o.feeTotal) || 0;
    const feeDeposit = Number(o.feeDeposit) || 0;
    // Demote status downward the same way the payment webhook promotes it
    // upward — but only while the order is still in an ordinary paid
    // state. 'installed' and 'cancelled' keep their status: the install
    // (or the cancellation) already happened, and a refund afterward is
    // bookkeeping on top of that history, not a reversal of it.
    let status = o.status;
    if (status === 'paid_in_full' || status === 'deposit_paid' || status === 'quoted') {
      if (feeTotal > 0 && amountPaid >= feeTotal) status = 'paid_in_full';
      else if (feeDeposit > 0 && amountPaid >= feeDeposit) status = 'deposit_paid';
      else status = 'quoted';
    }
    const refunds = Array.isArray(o.refunds) ? o.refunds.slice() : [];
    refunds.push({ amount, note, at: new Date().toISOString() });
    const update = { amountPaid, status, refunds };
    tx.set(ref, update, { merge: true });
    afterData = Object.assign({}, o, update);
  });
  if (afterData) await sendOrderNotification(afterData, orderId, 'refunded', { amount });
  return { ok: true };
});

// Bookkeeping only — doesn't change what checkLicense returns (paid_in_full
// already unlocks the app). Marks that you've personally finished the
// guided setup for a no-tech-expert order, so order-admin.html can show
// you what's actually still outstanding versus done.
exports.adminMarkInstalled = onCall({ region: 'us-central1', appCheckPages: true, secrets: ORDER_NOTIFICATION_SECRETS }, async (request) => {
  requireOwner(request);
  const orderId = String((request.data && request.data.orderId) || '').trim();
  if (!orderId) throw new HttpsError('invalid-argument', 'Missing order id.');
  const ref = ORDERS_REF().doc(orderId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Order not found.');
  if (snap.data().status !== 'paid_in_full') {
    throw new HttpsError('failed-precondition', 'This order is not fully paid yet.');
  }
  await ref.set({ status: 'installed' }, { merge: true });
  const after = await ref.get();
  await sendOrderNotification(after.data(), orderId, 'installed', {});
  return { ok: true };
});

exports.adminListInstallOrders = onCall({ region: 'us-central1', appCheckPages: true }, async (request) => {
  requireOwner(request);
  const snap = await ORDERS_REF().orderBy('createdAt', 'desc').limit(200).get();
  return { orders: snap.docs.map((d) => Object.assign({ id: d.id }, d.data())) };
});

// Called from app.js on load, ONLY when farm.config.js sets a
// licenseKey — see HOW-TO-SELL-INSTALLATIONS.md. No auth (nobody's
// signed in to anything yet at this point), and deliberately returns
// nothing beyond "is this active" — not the fee amounts, contact info,
// or anything else an order's own page already shows.
exports.checkLicense = onCall({ region: 'us-central1', appCheckExempt: true }, async (request) => {
  const licenseKey = String((request.data && request.data.licenseKey) || '').trim();
  if (!licenseKey) return { active: false };
  const snap = await ORDERS_REF().where('licenseKey', '==', licenseKey).limit(1).get();
  if (snap.empty) return { active: false };
  const o = snap.docs[0].data();
  return { active: o.status === 'paid_in_full' || o.status === 'installed', farmName: o.farmName || '' };
});

// ---------------------------------------------------------------------------
// Team voice calling — Africa's Talking Voice + their browser Client SDK.
//
// The short version: ONE real phone number is rented from Africa's Talking
// (a real recurring cost — see HOW-TO-TEAM-CALLING.md). Every team member
// then gets a free, app-only "extension" (a short name like "kf-john-4f2a",
// generated below, never a real phone number) that identifies THEIR browser
// tab to Africa's Talking. calls.html uses Africa's Talking's own
// africastalking-client SDK with a short-lived token (minted by
// getCallToken below) to open a WebRTC connection — from there:
//   - OUTBOUND (team member calls a farmer): entirely client-side.
//     calls.html calls client.call("+254...") directly — no server
//     involvement beyond minting the token once. The farmer sees the one
//     rented number as caller ID, never the team member's personal number.
//   - INBOUND (a farmer calls the rented number): Africa's Talking hits
//     voiceCallback below, which has to tell it, in XML, which team
//     member(s) to ring. This part — routing a real incoming call to a
//     browser Client by name — is the one piece that genuinely needs a
//     live test against Africa's Talking's current Voice docs before you
//     rely on it (their docs weren't fully pinned down while building
//     this). If calls don't ring on the browser side after setup, open
//     Africa's Talking's Voice docs, find the exact <Dial> syntax for
//     targeting a Client (not a phone number), and paste it over — same
//     as we did to fix the SMS endpoint earlier.
const AFRICASTALKING_VOICE_NUMBER = defineSecret('AFRICASTALKING_VOICE_NUMBER'); // the one rented number, e.g. +254711000000
const CALL_TOKEN_SECRETS = [AFRICASTALKING_USERNAME, AFRICASTALKING_API_KEY, AFRICASTALKING_VOICE_NUMBER];

function requireFarmAdmin(request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  if (request.auth.token.role !== 'administrator') {
    throw new HttpsError('permission-denied', 'Only the administrator can do this.');
  }
  return request.auth;
}

function genCallExtension(name) {
  const slug = String(name || 'team').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12) || 'team';
  const rand = Math.random().toString(36).slice(2, 8);
  // Africa's Talking client names: no spaces, kept short and plain here.
  return 'kf-' + slug + '-' + rand;
}

// Administrator generates (or regenerates) a team member's in-app calling
// extension and assigns it to them — the "numbers... generated by me and
// assigned to the team" piece. Safe to re-run on someone who already has
// one (e.g. if you suspect it leaked) — it just replaces it.
exports.adminGenerateCallExtension = onCall({ region: 'us-central1' }, async (request) => {
  requireFarmAdmin(request);
  const uid = String((request.data && request.data.uid) || '').trim();
  if (!uid) throw new HttpsError('invalid-argument', 'Missing team member.');
  const userSnap = await db.collection('users').doc(uid).get();
  if (!userSnap.exists) throw new HttpsError('not-found', 'That team member was not found.');
  const extension = genCallExtension(userSnap.data().name || userSnap.data().email);
  await db.collection('users').doc(uid).set({ callExtension: extension }, { merge: true });
  return { ok: true, extension };
});

// Administrator revokes a team member's calling extension (e.g. they left,
// or you just want to turn calling off for them). Doesn't touch anything
// else about their account.
exports.adminRevokeCallExtension = onCall({ region: 'us-central1' }, async (request) => {
  requireFarmAdmin(request);
  const uid = String((request.data && request.data.uid) || '').trim();
  if (!uid) throw new HttpsError('invalid-argument', 'Missing team member.');
  await db.collection('users').doc(uid).set({ callExtension: admin.firestore.FieldValue.delete() }, { merge: true });
  return { ok: true };
});

// Any signed-in team member with an assigned extension calls this from
// calls.html to get a short-lived token for Africa's Talking's browser
// Client SDK. Mints a fresh token every time calls.html loads rather than
// storing one, so revoking someone's extension (above) takes effect the
// next time they open the page, not just whenever a stored token expires.
exports.getCallToken = onCall({ region: 'us-central1', secrets: CALL_TOKEN_SECRETS }, async (request) => {
  const auth = request.auth;
  if (!auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const userSnap = await db.collection('users').doc(auth.uid).get();
  const extension = userSnap.exists ? userSnap.data().callExtension : null;
  if (!extension) {
    throw new HttpsError('failed-precondition', 'You do not have a calling extension yet — ask the administrator to set one up for you.');
  }
  const username = sval(AFRICASTALKING_USERNAME);
  const apiKey = sval(AFRICASTALKING_API_KEY);
  const voiceNumber = sval(AFRICASTALKING_VOICE_NUMBER);
  if (!username || !apiKey || !voiceNumber) {
    throw new HttpsError('failed-precondition', 'Calling is not set up yet — see HOW-TO-TEAM-CALLING.md.');
  }
  const fetch = require('node-fetch');
  const resp = await fetch('https://webrtc.africastalking.com/capability-token/request', {
    method: 'POST',
    headers: { 'apiKey': apiKey, 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({
      username: username,
      clientName: extension,
      phoneNumber: voiceNumber,
      incoming: true,
      outgoing: true,
    }),
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    logger.error('getCallToken: capability-token request failed', { status: resp.status, body: body.slice(0, 300) });
    throw new HttpsError('internal', "Could not get a calling token from Africa's Talking.");
  }
  const data = await resp.json();
  return { token: data.token, extension: extension };
});

// Africa's Talking Voice callback for the one rented number — set this
// exact URL (shown by `firebase deploy --only functions` after deploying,
// also visible via `firebase functions:list`) as the "Callback URL" on
// that number in the Africa's Talking dashboard. See the big comment above
// this section for the inbound-routing caveat.
// Protected the same way as the M-Pesa webhooks: the callback URL set in
// Africa's Talking (Voice → Phone numbers → callback URL) must end with
// ?key=<the MPESA_WEBHOOK_SECRET value>. Without it the call is refused, so
// nobody can call this URL to read the team's call extensions.
exports.voiceCallback = onRequest({ region: 'us-central1', secrets: [MPESA_WEBHOOK_SECRET] }, async (req, res) => {
  if (!checkWebhookSecret(req, res)) return;
  res.set('Content-Type', 'text/xml');
  try {
    const body = req.body || {};
    const callerNumber = String(body.callerNumber || body.from || '');
    const sessionState = String(body.callSessionState || body.callSessionEvent || '');
    // Only the fields needed to follow a call — not the whole request.
    logger.info('voiceCallback', { caller: callerNumber.slice(0, 6) + '…', sessionState, sessionId: String(body.sessionId || '').slice(0, 64) });

    // Ring every team member who currently has an assigned extension.
    // Africa's Talking's Dial action is documented for dialing phone
    // numbers; whether it also accepts Client names in the same
    // comma-separated phoneNumbers list the way this assumes is the one
    // thing to verify live — see the comment above this section.
    const usersSnap = await db.collection('users').where('callExtension', '!=', null).get();
    const extensions = usersSnap.docs.map((d) => d.data().callExtension).filter(Boolean);

    if (sessionState && sessionState.toLowerCase() !== 'new' ) {
      // This is Africa's Talking calling back again after the Dial attempt
      // ended (nobody answered, or the call finished) — don't dial again,
      // just end the call politely.
      res.send('<?xml version="1.0" encoding="UTF-8"?><Response><Say>Sorry, nobody is available to take your call right now. Please try again later.</Say></Response>');
      return;
    }

    if (!extensions.length) {
      res.send('<?xml version="1.0" encoding="UTF-8"?><Response><Say>Thank you for calling Kenokip Farm. Nobody is set up to take calls right now. Please try again later.</Say></Response>');
      return;
    }

    const xml = '<?xml version="1.0" encoding="UTF-8"?><Response><Say>Please hold while we connect you.</Say><Dial phoneNumbers="' + extensions.join(',') + '" record="true" sequential="false"></Dial></Response>';
    res.send(xml);
  } catch (err) {
    logger.error('voiceCallback failed', err);
    res.send('<?xml version="1.0" encoding="UTF-8"?><Response><Say>Sorry, something went wrong. Please try again later.</Say></Response>');
  }
});
