# Firebase App Check (H5): report

20 December 2026. **Status: code complete and tested; App Check is not yet
turned on in any project, and nothing is enforced.** The next steps are owner
actions in the Google consoles (section 9). Setup and procedures:
[APP-CHECK-AND-API-KEY.md](APP-CHECK-AND-API-KEY.md), Part 2.

## 1. Existing implementation: assessment

| Item checked | Finding |
| --- | --- |
| Initialisation | `app.js` → `initArtifact`: `initializeApp`, then App Check, then Firestore, Storage, Functions. Correct order. |
| SDK | Firebase JS 10.14.1 (compat), App Check script loaded in `index.html` and cached by `sw.js`. Supports `ReCaptchaEnterpriseProvider`; no upgrade needed for App Check. |
| Provider | reCAPTCHA Enterprise; automatic token refresh on. No reCAPTCHA v3 anywhere. |
| Configuration | `farm.config.js`: `appCheckSiteKey` (real farm) and `staging.appCheckSiteKey` (test copy), both `null`. The app only uses the staging key when it is on a staging address and talking to the test project. |
| Live site | `https://kenokipfarm.netlify.app/farm.config.js` (fetched 20 Dec 2026): `appCheckSiteKey: null`. **App Check is not running on the live app.** |
| Netlify | Static site, no build step, so no environment variables are involved. The Content-Security-Policy (report-only) already allows reCAPTCHA and the App Check token service. |
| Firebase app registration | Not visible from the code: whether the web apps are registered under App Check → Apps can only be checked in the console (section 9). |
| Callable functions | `ENFORCE_APP_CHECK` switch in `functions/mfaGate.js`, off. 11 functions were permanently exempt. |
| HTTP functions | 15 webhooks (M-Pesa, IntaSend, Africa's Talking) and `sensorIngest`, all called by outside servers or devices, each with its own secret. Since the staff badges: `verifyStaffBadge`, called by the public page `verify.html`; it now verifies App Check itself (section 4). |
| Debug provider | **None.** Automated or headless testing against an enforced test project was impossible. |
| Order pages | **Gap:** `order.html` and `order-admin.html` didn't load App Check, so their 9 functions, including `payOrderFee`, which starts an M-Pesa payment prompt, could never be protected. |
| Metrics and enforcement | Not visible from here. With no key deployed there can be no App Check traffic yet. Enforcement: off in code; console state to be confirmed by the owner. |

## 2. Missing configuration

Owner (consoles):

1. A reCAPTCHA Enterprise key for the **test** project, and the web app
   registered under App Check → Apps.
2. The same for the **real** project, after staging passes.
3. Confirm that no debug tokens are registered in the real project.
4. Confirm *Enforce* is currently off for every service in both projects.

Code (done in this step):

5. Debug provider for the test copy only, and removal of any debug token on
   the real farm.
6. App Check on the order pages.
7. A separate enforcement switch for the order pages' functions.
8. A staging probe tool, tests and documentation.

## 3. reCAPTCHA provider selected

**reCAPTCHA Enterprise**, score-based (no checkbox), one key per project:

- real farm: domain `kenokipfarm.netlify.app` only, no `localhost`;
- test copy: `staging--kenokipfarm.netlify.app`, plus `localhost`.

reCAPTCHA v3 isn't kept because nothing uses it. Enterprise is what Firebase
recommends for new web integrations, and its free tier (10,000 assessments a
month) covers a farm team with 1-hour tokens.

## 4. Firebase services covered

| Service | Sends tokens | Can be enforced | How |
| --- | --- | --- | --- |
| Cloud Firestore | Yes, once a key is set | Yes | console |
| Cloud Storage | Yes | Yes | console |
| App callables (114) | Yes | Yes | `ENFORCE_APP_CHECK` |
| Order pages' callables (9) and `verifyReceipt` | Yes, since this change | Yes, as a separate step | `ENFORCE_APP_CHECK_PAGES` |
| `checkLicense` | No: called from other farms' sites | **Never** (by design) | — |
| Authentication | Depends on SDK support | Not planned | see Part 2.5 |
| `verifyStaffBadge` (badge QR check, HTTP) | Yes (`verify.html`), once a key is set | Yes, with the pages switch | explicit check in `functions/appcheckHttp.js` |
| HTTP webhooks, `sensorIngest` | No: not browsers | **No.** They keep their own secrets | — |
| Scheduled jobs, Firestore triggers | Not client requests | Not applicable | — |

App Check doesn't replace sign-in, roles or the security rules. All of those
are unchanged, and the rules still decide every read and write.

## 5. Staging verification results

| Check | Result |
| --- | --- |
| Automated tests (`node tests/run-all.js --rules`): 39 groups, including 28 App Check checks and 330 emulator checks | **Passed** (in this environment) |
| Switch logic on the real firebase-functions handler: off answers; on refuses a call without a token; the two switches are independent; `checkLicense` never refused; no webhook enforced | **Passed** (unit) |
| Browser start-up order and debug guard (code checks) | **Passed** (unit) |
| Staging key, *Check connections*, employee and admin sessions, uploads | Key created 20 Dec 2026 and added to `farm.config.js` (`staging.appCheckSiteKey`); **checks pending** |
| Probe: missing, invalid, valid and expired tokens against staging | **Pending**: needs a key, a debug token and trial enforcement on staging |
| Scheduled jobs and webhooks unchanged on staging | **Pending** (expected unaffected: not wrapped) |

## 6. Production token verification results

**None yet.** App Check isn't running in production, so there are no tokens to
verify. No production result is claimed.

## 7. Enforcement status per service

| Service | Staging | Production |
| --- | --- | --- |
| Firestore | Not enforced (to confirm in console) | Not enforced (to confirm in console) |
| Storage | Not enforced (to confirm) | Not enforced (to confirm) |
| App callables | Off (`ENFORCE_APP_CHECK` unset) | Off |
| Order pages' callables | Off (`ENFORCE_APP_CHECK_PAGES` unset) | Off |
| Authentication | Not enforced | Not enforced |
| `verifyStaffBadge` | Off (logged only) | Off (logged only) |
| Webhooks, sensors | Not applicable | Not applicable |

## 8. Rejected requests and error metrics

None yet: nothing is enforced, and no keys are deployed. Fill in as data
arrives:

| Date | Project | Firestore verified / unverified | Storage verified / unverified | Callables non-VALID (by function) | Notes |
| --- | --- | --- | --- | --- | --- |
| — | — | — | — | — | not started |

## 9. Owner actions still required

1. **Staging key**: create it and register the test web app (Part 2.2, steps
   1–3). Send me the site key (it is public) and I'll add it to
   `farm.config.js` on the `staging` branch.
2. **Debug token** for the test project: register one under *Manage debug
   tokens*, then run `tools/appcheck-probe.js` with it (Part 2.4). Don't send
   the token in chat.
3. **Approve trial enforcement on staging** (Part 2.4 step 4), then run the
   staging checks.
4. **Production key** (Part 2.2 step 4), then deploy the site to production.
   Monitoring only.
5. **Look at the metrics** (Part 2.3) during normal farm work and fill in
   section 8.
6. **Approve enforcement one service at a time** (Part 2.5) once the numbers
   meet the readiness test.
7. Confirm in both projects that *Enforce* is off today and that `kenokip-farm`
   has no debug tokens.

## 10. Remaining security risks

- **Until enforcement, App Check blocks nothing.** Scripts can still call
  Firestore, Storage and functions with the public config; the security rules
  and the sign-in, role and 2-step checks are what protect the data.
- **reCAPTCHA scores can be fooled** by determined attackers using real
  browsers. App Check raises the cost of abuse; it is not authentication.
- **`checkLicense` stays open** (read-only licence lookup by key).
- **Webhooks rely on their own secrets.** Already checked in earlier phases;
  unchanged here.
- **Old app copies** on phones that haven't reloaded will show as unverified.
  The readiness test in Part 2.5 accounts for that.
- **Sold farms' own deployments** use their own projects and keys. This change
  doesn't turn App Check on for them.
- **Authentication enforcement** isn't part of this plan; sign-in requests stay
  unprotected by App Check.
