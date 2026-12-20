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

**Status (20 December 2026):** code ready on both. **App Check is off on the
live site** (no site key in the deployed `farm.config.js`), and nothing is
enforced anywhere. The console steps are owner actions; the code can't reach
the Google consoles. The H5 report is [APPCHECK-REPORT.md](APPCHECK-REPORT.md).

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

| Piece | What it does | Where |
| --- | --- | --- |
| Provider | **reCAPTCHA Enterprise** (Firebase's current web provider; reCAPTCHA v3 isn't used anywhere, so there is nothing to keep it for). Score-based, invisible to users. | `app.js`, `order.html`, `order-admin.html` |
| Start-up order | App Check is activated right after `initializeApp` and before Firestore, Storage, Auth or Functions are used, so every request carries a token. | `app.js` → `initArtifact` |
| Token refresh | Automatic (`activate(provider, true)`). | same |
| Off switch | No site key → App Check isn't started and nothing changes. | `farm.config.js` |
| Real farm key | `appCheckSiteKey` | `farm.config.js` |
| Test copy key | `staging.appCheckSiteKey`, used only when the page runs on a staging address **and** talks to the test project | `farm.config.js` |
| Debug provider | Test copy only (2.6). On any other project the debug setting is deleted before App Check starts. | `app.js` → `appCheckDebugSetup` |
| Order pages | Since H5 they also start App Check with the real farm's key before calling functions. | `order.html`, `order-admin.html` |
| Firestore, Storage | Enforced from the Firebase console, one button per service. | console |
| Callable functions | Two switches in the code, both off: `ENFORCE_APP_CHECK` (the app's callables) and `ENFORCE_APP_CHECK_PAGES` (the order pages' 9 functions and `verifyReceipt`). `checkLicense` is never enforced: it is called from other farms' own websites, which can't get this project's tokens. | `functions/mfaGate.js` |
| HTTP endpoints called by a page | `verifyStaffBadge` (the staff badge QR check, `verify.html`) verifies the App Check token itself (`functions/appcheckHttp.js`): every request is logged as VALID / MISSING / INVALID, and refused only when `ENFORCE_APP_CHECK_PAGES=true`. `verify.html` sends a token once a site key is set. | `functions/badges.js`, `verify.html` |
| Other HTTP endpoints | Not covered by App Check, on purpose: the M-Pesa, IntaSend and Africa's Talking webhooks are called by those companies' servers and `sensorIngest` by the sensor boxes, never by a browser. They keep their own secrets and checks. | `functions/index.js`, `functions/sensors.js` |
| Scheduled jobs, Firestore triggers | Not requests from a client; App Check doesn't apply. | — |

**Where the settings live.** The site is static (Netlify serves the files as
they are, with no build step), so the settings are in `farm.config.js`, not
in Netlify environment variables. Site keys are **public by design**, like the
web API key. The reCAPTCHA *secret* side stays in Google; this app never
needs it. Netlify holds no App Check setting for production or staging.

**Domains**

| Project | Key | Domains to list on the key |
| --- | --- | --- |
| Real farm `kenokip-farm` | production reCAPTCHA Enterprise key | `kenokipfarm.netlify.app` (and a custom domain if one is added later). **No `localhost`.** |
| Test `kenokip-farm-staging-5c97d` | separate staging key | `staging--kenokipfarm.netlify.app`; `localhost` allowed here only, for development |

reCAPTCHA accepts subdomains of a listed domain, so the production key also
works on `*--kenokipfarm.netlify.app` addresses. That is harmless: the app on
those addresses uses the test project and the test key; only the order pages
there talk to the real farm, as they always have.

### 2.2 Create the keys and register the apps (owner)

Do the **test project first**.

1. Google Cloud console, project `kenokip-farm-staging-5c97d` → **Security →
   reCAPTCHA** (enable the API if asked) → **Create key**:
   - name `Kenokip test copy`, platform **Website**;
   - domains `staging--kenokipfarm.netlify.app` and `localhost`;
   - leave **"Use checkbox challenge" off** (score-based key);
   - Create. Copy the **key ID** (the site key). It is public.
2. Firebase console, same project → **App Check → Apps** → the web app →
   **reCAPTCHA Enterprise** → paste the site key → token time-to-live 1 hour →
   Save.
3. Send me the site key (it is public) or paste it yourself into
   `farm.config.js` → `staging.appCheckSiteKey: '…'` on the `staging` branch.
4. After staging checks (2.4) pass, repeat 1–2 in project `kenokip-farm` with
   domain `kenokipfarm.netlify.app` only, and put that key in
   `appCheckSiteKey`. That goes live with the next Netlify deploy of `main`.

Never paste a reCAPTCHA **secret key**, service-account key or API secret
anywhere in this repository or in chat. None is needed.

### 2.3 What "monitoring" means

With a key set and nothing enforced, requests are **counted, never refused**.

**Firestore, Storage (and Authentication if listed):** Firebase console →
**App Check → APIs** → the service. Per period it shows:

- *Verified requests*: from the real app;
- *Unverified: outdated client requests*: app versions without App Check (old
  copies on phones, or the order pages before H5);
- *Unverified: unknown origin requests*: anything else, including scripts.

**Callable functions:** each call writes a log line. Google Cloud console →
**Logging → Logs Explorer**:

```
labels."firebase-log-type"="callable-request-verification"
jsonPayload.verifications.app!="VALID"
```

Group by `resource.labels.service_name`. `MISSING` = no token; `INVALID` = a
token that failed (wrong project, expired, forged). `checkLicense` is expected
to show `MISSING`.

**Badge check (`verifyStaffBadge`, an HTTP function):**

```
labels."firebase-log-type"="app-check-http"
jsonPayload.appCheck!="VALID"
```

Write what you see in the table in [APPCHECK-REPORT.md](APPCHECK-REPORT.md),
section 8.

### 2.4 Staging checks (before the real farm)

With the staging key set, on `staging--kenokipfarm.netlify.app`:

1. **Settings → Team security → Check connections**: every line OK, App Check
   OK.
2. As an employee and as an administrator: open pages, add a record (Firestore
   write), upload a photo (Storage), open a payslip or the Directory
   (callables).
3. Run the probe from the repository folder:
   ```
   set APPCHECK_DEBUG_TOKEN=<debug token registered in the TEST project>
   node tools/appcheck-probe.js
   ```
   With nothing enforced every row says *passed App Check*. That proves
   nothing is refused yet, not that tokens are valid; validity is in 2.3.
4. **Trial enforcement on staging only** (needs your go-ahead):
   - App Check → APIs → Cloud Firestore → **Enforce**; Cloud Storage →
     **Enforce**;
   - create `functions/.env.kenokip-farm-staging-5c97d` with
     `ENFORCE_APP_CHECK=true` and `ENFORCE_APP_CHECK_PAGES=true`, then deploy
     functions to staging;
   - run the probe again: *missing* and *invalid* must say **REFUSED**,
     *valid* must say *passed*; an hour later run it again for *expired*;
   - repeat step 2 in the browser: everything must still work.
5. Scheduled jobs and webhooks: the next scheduled run still succeeds
   (function logs), and a sandbox M-Pesa payment still lands. They don't use
   App Check, so these confirm nothing else changed.

### 2.5 Enforcement on the real farm (only with your approval, one service at a time)

**Readiness is decided by the numbers, not by how many days have passed.** A
service is ready when, over a stretch that includes normal working days for
every role:

- every app action the team uses shows up as *verified* (or `VALID` in the
  function logs);
- the unverified requests that remain are explained: scripts you want
  blocked, `checkLicense`, or old app copies whose owners have since opened
  the updated app;
- *Check connections* is green for the owner and at least one employee.

| Step | What | Undo |
| --- | --- | --- |
| 1 | Cloud Storage → **Enforce** (fewest users affected: photos only) | **Unenforce** (minutes) |
| 2 | Cloud Firestore → **Enforce** | **Unenforce** |
| 3 | `functions/.env.kenokip-farm`: `ENFORCE_APP_CHECK=true`, deploy functions | set `false`, deploy functions |
| 4 | after the order pages and the badge check show `VALID` calls: `ENFORCE_APP_CHECK_PAGES=true`, deploy functions | set `false`, deploy functions |
| — | Authentication: not planned. Only consider it if App Check → APIs lists Authentication *and* its metrics show the app's sign-ins as verified; password-reset and sign-in links must be re-tested first. | — |

After each step: *Check connections*, one employee session, one photo upload,
and the logs query in 2.3 for refusals. If anything legitimate is refused,
undo that step first and investigate second.

### 2.6 Debug provider (test copy, developers and automated tests)

- Works **only on the test copy** (`STAGING.active`). On the real farm's
  pages, and on the order pages everywhere, the debug setting is deleted
  before App Check starts.
- Turn on: in the browser console on the test copy run
  `localStorage.setItem('kf-appcheck-debug','true')` and reload. The console
  prints a debug token. Register it in the **test** project → App Check →
  Apps → ⋮ → **Manage debug tokens**.
- For scripts: register a token once, then set
  `localStorage.setItem('kf-appcheck-debug','<that token>')`, or pass it to
  the probe as `APPCHECK_DEBUG_TOKEN`.
- Turn off: `localStorage.removeItem('kf-appcheck-debug')`.
- Local development: add `localhost` to `staging.hosts` in your **own,
  uncommitted** copy of `farm.config.js`, so the page uses the test project.
- CI and the automated tests use a fake Firebase and the emulators, which
  don't check App Check; no debug token is needed or stored there.
- **Never register a debug token in the real farm's project.** Check it
  stays empty: `kenokip-farm` → App Check → Apps → Manage debug tokens.
- A debug token is a credential for the test project: keep it out of chat,
  commits and screenshots; delete it in the console when no longer needed.

### 2.7 Troubleshooting

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| *Check connections*: App Check **Problem** | Site key typed wrong, domain not on the key, reCAPTCHA Enterprise API not enabled, or the key not registered under App Check → Apps | Fix in the consoles; nothing is refused while unenforced |
| Console: `AppCheck: ReCAPTCHA error` or `appCheck/recaptcha-error` | Domain missing from the key, or an ad blocker blocking `www.google.com/recaptcha` | Add the domain; try without the blocker |
| Console: `appCheck/throttled` | Many failed attempts; the SDK waits before retrying | Fix the cause, wait, reload |
| After enforcing Firestore: "Missing or insufficient permissions" for a user | That device has no valid token (old app copy, blocked reCAPTCHA) | Ask them to reload; if many, **Unenforce** first |
| After enforcing functions: calls fail with `unauthenticated` / "Unauthenticated" | Call without a valid token | `ENFORCE_APP_CHECK=false`, deploy, then check the logs query |
| Order page fails after step 4 | The page loaded from a cached copy without App Check | Hard reload; if it persists, set `ENFORCE_APP_CHECK_PAGES=false` |
| Debug token rejected on staging | Not registered in the test project, or registered in the wrong project | Register it under the test project's web app |

### 2.8 Rollback summary

| Change | Undo | Time |
| --- | --- | --- |
| API key restriction | Credentials → key → restrictions *None* | ~5 min |
| App Check client (monitoring) | `appCheckSiteKey: null` (or `staging.appCheckSiteKey: null`), deploy the site | one Netlify deploy |
| Firestore / Storage enforcement | App Check → APIs → **Unenforce** | minutes |
| App callables enforcement | `ENFORCE_APP_CHECK=false`, deploy functions | ~5–10 min |
| Order pages enforcement | `ENFORCE_APP_CHECK_PAGES=false`, deploy functions | ~5–10 min |
| Order pages App Check client | revert the H5 commit's `order.html` / `order-admin.html` changes | one Netlify deploy |

Unenforcing never deletes data and never signs anyone out.
