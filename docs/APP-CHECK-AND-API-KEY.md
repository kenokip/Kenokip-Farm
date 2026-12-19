# App Check and the web API key

Two separate locks against someone using the farm's public settings from
their own script instead of the real app:

- **The API key restriction** limits *which Google services* the key can reach
  and *from which websites*. It is one console setting and can be undone in
  minutes.
- **App Check** makes each request carry a short-lived token proving it came
  from the real app on a real browser (checked by reCAPTCHA Enterprise).

Neither replaces the database rules; the rules still decide who may read and
write what. These two cut down spam, cost and scripted probing.

**Status:** code ready on both. **Nothing applied in the consoles yet; these
are owner actions** (the code can't reach the Google consoles).

---

## Part 1: API key restriction

### 1.1 What uses the key

The key starting `AIzaSyAEsR…` is the Firebase web key of project
`kenokip-farm`. It is public by design (it is in every web page) and is not a
password. It is used by:

| Where | What it calls |
| --- | --- |
| `app.js` (the farm app) | Sign-in (Identity Toolkit, Secure Token), Firestore, Storage, App Check, Installations + FCM (phone alerts) |
| `sw.js` (background phone alerts) | Installations, FCM Registration |
| `order.html` (public installation order page) | Only Cloud Functions, which do not check the key |
| `order-admin.html` | Sign-in, Cloud Functions |
| `app.js` licence check on **other farms' sites** (`kenokipLicensing`) | Only Cloud Functions (`checkLicense`) |

Cloud Functions (callable) do not use the API key at all, so restricting the
key never breaks a function call by itself.

### 1.2 The restriction to set

Google Cloud console → **APIs & Services → Credentials** → the key named
*Browser key (auto created by Firebase)* → **Edit**.

**Application restrictions → Websites**, add:

```
https://kenokipfarm.netlify.app/*
https://*--kenokipfarm.netlify.app/*
https://kenokip-farm.firebaseapp.com/*
https://kenokip-farm.web.app/*
```

Add any custom domain the farm uses (for example `https://farm.example.com/*`).
Add `http://localhost:*/*` only on a separate development key, not this one.

**API restrictions → Restrict key**, tick exactly:

- Identity Toolkit API
- Token Service API
- Cloud Firestore API
- Cloud Storage for Firebase API
- Firebase Installations API
- FCM Registration API
- Firebase App Check API

Do **not** tick anything else. The key does not need Cloud Functions, Maps,
reCAPTCHA Enterprise (which uses its own site key) or any admin API.

Save. It takes up to 5 minutes to apply.

### 1.3 Check that everything still works (owner, 10 minutes)

On the real address, signed in as the owner:

1. **Settings → Team security → Check connections.** Every line must show ✓:
   sign-in token refresh, database read, backend functions, file storage,
   App Check (or "off" until Part 2).
2. Sign out and back in. Reset a password from the sign-in screen (*Forgot
   password*), using a test account.
3. Turn phone alerts off and on (Settings → Notifications) on one phone.
4. Upload a photo (for example an expense receipt) and open it.
5. Open `order.html` and look up an existing order.
6. On one sold farm's site, open Settings and check the licence shows as
   active. (It should, since the licence check doesn't use the key, but check.)

If any step fails: **APIs & Services → Credentials → the key → set "None" for
both restrictions → Save** (undo), wait 5 minutes, and send me the error shown
in the browser console.

### 1.4 Final restrictions (fill in when done)

| Setting | Value | Set on | Checked by |
| --- | --- | --- | --- |
| Websites | (as 1.2) | — | — |
| APIs | (as 1.2) | — | — |
| Connection check result | — | — | — |

---

## Part 2: App Check

### 2.1 How it is built

- The farm app loads Firebase App Check and, **only when a site key is set**
  in `farm.config.js` (`appCheckSiteKey`), activates it with reCAPTCHA
  Enterprise and automatic token refresh. With no key, App Check is off and
  nothing changes.
- The test copy uses its own key (`staging.appCheckSiteKey`), so test
  traffic never mixes with the real farm's figures.
- **Firestore and Storage** are enforced from the Firebase console (a button
  per service).
- **Backend functions** are enforced by one switch in the code: the
  `ENFORCE_APP_CHECK` setting (`functions/mfaGate.js`). Off by default.
  Functions used by pages that can't carry App Check are always exempt
  (`appCheckExempt: true`):
  - public order page: `submitInstallRequest`, `getInstallOrder`, `payOrderFee`;
  - order admin page: `adminListInstallOrders`, `adminSetOrderFee`,
    `adminMarkInstalled`, `adminUpdateOrderDetails`, `adminCancelOrder`,
    `adminRecordRefund` (these already require the administrator to be signed in);
  - other farms' sites: `checkLicense`;
  - printed receipt check: `verifyReceipt`.
- Webhooks (M-Pesa, IntaSend, Africa's Talking) and the sensor endpoint are
  plain web addresses with their own secret keys; App Check doesn't apply.

A test (`tests/unit/appcheck.test.js`) runs the real request handler and
checks: switch off, a call without a token is answered; switch on, it is
refused; an exempt function still answers; and the exempt list is exactly
the eleven above.

### 2.2 Switch on monitoring (owner, 15 minutes; blocks nothing)

1. Firebase console → **App Check → Apps** → the web app → **reCAPTCHA
   Enterprise** → create a site key. Add the domains
   `kenokipfarm.netlify.app` and `kenokip-farm.firebaseapp.com`. Save.
2. Copy the **site key** (not secret) into `farm.config.js`:
   `appCheckSiteKey: '6L…'`. Commit to `main`; Netlify deploys it.
3. Open the app, **Settings → Team security → Check connections**: the App
   Check line must show ✓.

Nothing is blocked yet. Do **not** press *Enforce* anywhere.

### 2.3 Watch for 1–2 weeks

**Firestore and Storage:** Firebase console → **App Check → APIs** → Cloud
Firestore / Cloud Storage. It shows, per day:

- *Verified*: from the real app;
- *Unverified: outdated client*: an old app version without App Check
  (phones that haven't updated yet);
- *Unverified: unknown origin*: scripts, or a page that doesn't load App Check.

**Backend functions:** each call writes a log line with its App Check result.
Google Cloud console → **Logging → Logs Explorer**, query:

```
labels."firebase-log-type"="callable-request-verification"
jsonPayload.verifications.app!="VALID"
```

Group by `resource.labels.service_name` to see which functions get calls
without a valid token. Exempt functions will show `MISSING` and that is
expected.

Write the figures here each week:

| Week | Firestore verified | Storage verified | Functions with non-VALID calls (not exempt) | Notes |
| --- | --- | --- | --- | --- |
| — | — | — | — | not started |

### 2.4 Enforcement plan (only after monitoring, and with approval)

Go ahead only when, for 7 days in a row, verified is above 99 % and the
unverified requests are explained (old phones that have since updated, or
known scripts you want blocked).

| Step | What | Undo |
| --- | --- | --- |
| 1 | App Check → APIs → **Cloud Firestore → Enforce**. Wait 2 days, watch for complaints and for "Missing or insufficient permissions" in the browser console. | **Unenforce** (minutes) |
| 2 | **Cloud Storage → Enforce**. Wait 2 days. | **Unenforce** |
| 3 | Functions: create `functions/.env.kenokip-farm` with the line `ENFORCE_APP_CHECK=true` and deploy functions. | Delete the line (or set `false`) and deploy functions |
| — | Leave **Authentication (Identity Toolkit)** unenforced for now: it is in preview and would block password reset links opened in some mail apps. | — |

Before step 1, every person must be on the app version that has the site key
(it loads automatically; ask anyone who hasn't opened the app in two weeks to
open it once).

---

## Rollback summary

| Change | Undo | Time |
| --- | --- | --- |
| API key restriction | Credentials → key → restrictions *None* | ~5 min |
| App Check monitoring | Set `appCheckSiteKey: null` and deploy | one Netlify deploy |
| Firestore/Storage enforcement | App Check → APIs → **Unenforce** | minutes |
| Functions enforcement | `ENFORCE_APP_CHECK=false`, deploy functions | ~5 min |
