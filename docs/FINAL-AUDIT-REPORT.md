# Kenokip Farm — final security audit and production-readiness assessment

Audit date: 21 December 2026. Code audited: `main` at `5623486` (merge of PR #27).

## How to read this report

Every finding uses one of these statuses. They are not interchangeable.

| Status | Meaning |
|---|---|
| **Verified** | Proven by an automated test that ran during this audit, or by a live check of the production site or service with recorded output. |
| **Implemented but not verified** | The code or rule exists on `main`, but it has not been tested end to end in staging or production during this audit. |
| **Requires owner configuration** | It depends on a setting in the Firebase, Google Cloud, Netlify or GitHub console that the auditor could not read. |
| **Not implemented** | No code or configuration exists. |
| **Failed testing** | A test or live check showed the control does not work as intended. |

### Limits of this audit

- **Production.** The auditor did not run any tool against the production Firebase project `kenokip-farm`, by design. Production evidence comes from two sources only:
  - public HTTP responses from `kenokipfarm.netlify.app`;
  - output the owner pasted from their own deploy commands and from the in-app **Check connections** screen.
- **Staging.** The audit container cannot reach the staging site or the staging Firebase project. The 18 staging end-to-end scenarios were therefore **not run**. Section 5 lists each one. The local automated suite ran against the Firebase emulators.
- **Consoles.** The GitHub REST API refused reads of Actions secrets, environments, code-scanning alerts and secret-scanning alerts. Those items are marked unverified.

---

## 1. Executive summary

Kenokip Farm has a strong security design for an app of its size:

- Every privileged server call is checked on the server for role, 2-step sign-in and session age.
- Money, HR, payroll and private employee records each live in their own documents behind narrow Firestore rules.
- Webhooks are authenticated with secret keys.
- Backups are checksummed, retained and health-checked.

The automated suite passes on current `main`. Production is running the audited code: the owner's deploy recorded all 161 functions, Firestore rules and Storage rules as deployed.

Several controls that the business depends on are **not yet active or not yet proven**:

- App Check is switched off in production.
- The Content Security Policy only reports violations; it does not block anything.
- The `main` branch has no protection rules.
- No staging end-to-end test of the full business flows ran during this audit.
- Point-in-time recovery, API key restrictions and the production 2-step sign-in policy have not been checked in the console.
- Two design limits remain:
  - Customer and supplier records, along with most farm records, sit in one shared document. Every staff member can read that document.
  - The weekly backup, which includes private data, is sent as an email attachment.

**Recommendation: Ready with specific restrictions** (section 10). No Critical vulnerability was found. Five High items should be closed before the farm relies on the app as its only record of finance and staff data.

---

## 2. Scorecard

| # | Area | Status | Evidence | Outstanding issue | Risk | Recommended action |
|---|---|---|---|---|---|---|
| 1 | Authentication and admin 2-step sign-in | Implemented but not verified (production) | `mfaGate.js` on every callable. Unit tests "2-step sign-in" 26/26 and "Account security" 43/43. Rules tests `mfa.test.mjs` cover `mfaReq` and decimal `auth_time` | Production 2-step policy level and enrolment of every admin are not confirmed | High | Owner signs in as each admin on a fresh browser and confirms the second step is demanded |
| 2 | Firestore rules | Verified (emulator); deployed (owner's deploy log) | Emulator rules suite 341/341 passed. Catch-all deny at the end of `firestore.rules` | All staff can read `farms/kenokip`, which holds customers and suppliers | Medium | Move customers and suppliers to their own collection with role-limited reads |
| 3 | Storage rules | Verified (emulator and live) | Rules tests, including 4 decimal-token tests (PR #27). Live **Check connections** shows "Photo storage OK" | None | Low | — |
| 4 | App Check | Not active in production | Live `farm.config.js` has `appCheckSiteKey: null`. **Check connections** shows "not turned on". Switches `ENFORCE_APP_CHECK*` are off. Unit tests 30/30 | Staging key registration, debug-token probe, monitoring and the enforcement decision are all pending | High | Follow `docs/APPCHECK-REPORT.md` in staging first. Enforce only with owner approval after metrics review |
| 5 | Authentication and authorisation in functions | Implemented in source; partly verified | Role helpers on all sampled privileged callables. Webhook unit tests 24/24 | Public `submitInstallRequest` and `payOrderFee` have no rate limit | Medium | Add `allow()` limits per IP and per order |
| 6 | Webhook and payment secrets | Implemented in source; verified (unit) | URL key checked by `checkWebhookSecret` and a timing-safe compare (IntaSend). Secrets live in Secret Manager. No secrets found in the repository | M-Pesa callbacks are not signed by Safaricom, so the URL key is the only check | Medium | Also confirm each M-Pesa callback by querying transaction status before marking money as received |
| 7 | API key restrictions | Requires owner configuration | Cannot be read from here | Browser key restriction (HTTP referrers and API list) is unconfirmed | Medium | Restrict the key in Google Cloud Console → Credentials |
| 8 | Security headers and CSP | Verified for headers; CSP failed as an enforcing control | Live response includes HSTS with preload, `X-Frame-Options: SAMEORIGIN`, `nosniff`, Referrer-Policy and Permissions-Policy. The CSP is `Content-Security-Policy-Report-Only` | CSP does not block injected script | High | Review the reports, then switch to an enforcing CSP |
| 9 | Employee and payroll privacy | Implemented in source; verified (emulator and e2e) | Payroll, HR and private-profile documents have narrow rules. Directory unit tests 55/55. E2E "employees" 17 and "directory" 49 | Not run in staging with real roles | Medium | Run staging scenarios 7–10 (section 5) |
| 10 | Role-based permissions | Implemented in source; verified (emulator) | `jobAllowedFarmKeys` and `noMassDelete` limit writes per job title. Rules tests pass | Reads of the farm document are not split by role (see #2) | Medium | As #2 |
| 11 | Audit logging | Implemented in source | `audit.js` and the server change log. Unit tests 15/15 | Retention and review have not been checked in production | Low | Owner reviews the activity log monthly |
| 12 | Account recovery and sessions | Implemented in source; verified (unit) | Password reset is rate limited (3 per 15 minutes per email, 10 per hour per IP). Admin sessions expire after 12 hours. Sign-in failures are rate limited | Not tested end to end in staging | Medium | Staging scenarios 3–4 |
| 13 | Dependency vulnerabilities | Implemented; 4 moderate open | `npm audit`: `functions` 9 moderate, `tests` 7 moderate (dev only), region probe 0. Dependabot: 4 open moderate alerts (`uuid` in functions; `glob`/`minimatch` in tests). No High or Critical findings | `uuid` is reached only through Google client libraries; the affected buffer argument is not used by the app | Low | Accept for now; take the patched release when firebase-admin 13.x ships it |
| 14 | GitHub secrets and environment protection | Failed testing (branch); not verified (rest) | `main` has no branch protection and 0 rulesets. Secret scanning and push protection are on. Workflows use `contents: read` and no repository secrets | Anyone with write access, or a stolen token, can push to `main`. Netlify then deploys it straight to production | High | Protect `main`: require a PR and a passing "tests" check, and block force-pushes |
| 15 | Backups | Implemented; verified (unit); production runs not seen by the auditor | Weekly backup with retry, SHA-256 index, 26-copy retention, morning health check. "Backup scope" tests 3/3 | Backups are emailed as attachments with private data. They are stored in the same project. PITR and `dailyExport` are not confirmed | High | See section 7 |
| 16 | Restore | Implemented but not verified in this audit | Restore drill documented in `docs/RECOVERY.md` and `docs/drills/` | No restore was performed during this audit | Medium | Do a staging restore drill each quarter |
| 17 | Architecture and scale | Implemented; known limit | `farms/kenokip` is one document with a 1 MiB ceiling. No `firestore.indexes.json`. Pagination on 17 list queries | Growth of the farm document; indexes created only in the console are not under version control | Medium | Export indexes to `firestore.indexes.json`. Monitor the farm document's size |
| 18 | Regions | Implemented; assessment incomplete | Functions in `us-central1`, Firestore in `eur3`. "Function regions" unit tests 28/28 | Latency runs 2 and 3 are pending. The region probe is broken by Dependabot #24 (firebase-admin 14) | Low | Pin the probe to firebase-admin 13, then finish the L6 runs |
| 19 | Environment separation | Implemented in source; verified (unit) | `farm.config.js` selects staging only for `staging--kenokipfarm.netlify.app`. "Test copy (staging) safety" tests 12/12 | `.firebaserc` defaults to production | Low | Always pass `--project` (already the documented practice) |
| 20 | Site exposure | Verified (live) | Netlify publishes the repository root, so `/functions/`, `/docs/` and `/tests/` are served. `.firebaserc` and `functions/.env` return 404 | No extra leak, because the repository is public | Low | Optional: publish only the app files |

---

## 3. Verified controls

All of these were verified during this audit with recorded evidence.

**Automated suite on `main` at `5623486`**

Unit and end-to-end results:

| Area | Checks passed |
|---|---|
| Merge | 10 |
| Webhook secret checks | 24 |
| Server change log | 15 |
| Test copy (staging) safety | 12 |
| 2-step sign-in | 26 |
| Account security | 43 |
| App Check switch | 30 |
| Push token guard | 10 |
| Backup scope | 3 |
| Employee directory | 55 |
| Staff ID badges | 25 |
| Function regions | 28 |
| E2E: saving | 11 |
| E2E: saving-reopen | 1 |
| E2E: features | 18 |
| E2E: animals | 22 |
| E2E: money-move | 16 |
| E2E: business | 16 |
| E2E: employees | 17 |
| E2E: directory | 49 |
| E2E: shifts | 15 |
| E2E: sectors | 23 |
| E2E: reports | 10 |
| E2E: pdf | 11 |
| E2E: devices | 1 |
| E2E: payments | 29 |
| E2E: staff-settings | 9 |
| E2E: recovery | 13 |
| E2E: mfa | 16 |
| E2E: stepup | 34 |
| E2E: badges | 12 |
| **Security rules + backend (Firestore and Storage emulators, Java 25)** | **341** |

Result: `All checks passed.` Exit code 0. 32 sections in total.

**Live production checks**

- **Security headers** on `kenokipfarm.netlify.app`: HSTS with preload, frame protection, `nosniff`, Referrer-Policy and Permissions-Policy are present.
- **Push service worker:** `/firebase-messaging-sw.js` returns 200. The app is v135 and includes the push-token guard. This was the fix for the sign-in failure on notification-enabled browsers (PR #26).
- **Check connections** (owner screenshot): Sign-in, Database, Backend functions and Photo storage are all OK.
- **Deploy record** (owner's deploy log, then `check-deployed` MATCH 161 by name):
  - all 161 functions;
  - Firestore rules;
  - Storage rules (PR #27).

**Repository and GitHub**

- **Secret scan:** no secrets in the repository, only key-format validators and a fake test key.
- **GitHub settings:** secret scanning, push protection and Dependabot security updates are enabled.
- **CI workflows:** read-only token permissions, no `pull_request_target`, no repository secrets used.

---

## 4. Outstanding configuration (owner, in consoles)

| Item | Where | Why it matters |
|---|---|---|
| Protect the `main` branch | GitHub → Settings → Rules | Netlify deploys `main` straight to production |
| Point-in-time recovery | Firebase → Firestore → Disaster recovery | Recovers from accidental overwrites within 7 days |
| `dailyExport` bucket and switch | App settings plus a Cloud Storage bucket in another project or with a retention lock | Gives a copy outside the app's own bucket |
| Restrict the browser API key | Google Cloud Console → Credentials | Limits abuse of the public key |
| App Check: register the staging key, then monitor | Firebase → App Check | Keeps scripted clients away from callables |
| Confirm the 2-step policy for all admins | Sign in as each admin | 2-step sign-in is not proven per user |
| Redeploy `weeklyDigest`, if the earlier IAM error persists | Owner's terminal | The last deploy log showed an invoker IAM failure |
| Report the result of the badge QR scan | Phone camera on a printed badge | `verifyStaffBadge` has not been confirmed live |
| Netlify CSP: move from report-only to enforced | `netlify.toml` (needs a reviewed PR) | Blocks injected script |

---

## 5. Failed tests and their causes

| Test | Result | Cause |
|---|---|---|
| Full automated suite (unit, E2E and the 341-check rules emulator suite) | **Passed**, exit code 0 | — |
| CSP enforcement (live header check) | **Failed** | The header is `Content-Security-Policy-Report-Only` |
| Branch protection on `main` (GitHub API) | **Failed** | No protection and no rulesets are configured |
| App Check active in production | **Failed / not active** | No site key in the production config, and enforcement is off by design until approved |

**Staging end-to-end scenarios: not run.** The container cannot reach staging. These scenarios need the owner or an approved staging session:

1. New admin sign-in with 2-step enrolment
2. Second step demanded on a new device
3. Password reset email and its rate limit
4. Session expiry after 12 hours for admins
5. Worker role blocked from finance pages and calls
6. Finance role blocked from HR records
7. Payroll run and payslip visibility for the employee only
8. Private profile (date of birth, ID) hidden from other staff
9. Recruitment CV upload and download limited to HR
10. Employee directory and badge QR verification
11. Expense with photo attachment, viewable by the allowed roles only
12. Sale and customer record write by an allowed job title
13. Sensor ingest with a valid key and a rejected key
14. Webhook with a wrong key rejected (IntaSend, M-Pesa)
15. Install order and payment with a test STK push
16. Manual backup, checksum and health-check email
17. Restore into staging from a backup
18. App Check in monitor mode with a debug token

---

## 6. Critical and high vulnerabilities

**Critical: none found.**

**High**

| ID | Finding |
|---|---|
| H-1 | **`main` is unprotected while Netlify auto-deploys it.** One bad push, or a compromised GitHub token, changes production with no review or test gate. |
| H-2 | **The CSP is report-only.** If any script injection were found, nothing would block it. Admin pages handle money and staff data. |
| H-3 | **App Check is off in production.** Callables rely on authentication only. Public callables (applications, contact, install orders) can be scripted. |
| H-4 | **Backups are emailed with private data and stored in the same project.** Anyone who gets into the owner's mailbox gets a full farm copy. A project-level loss would also take the in-project backups with it. |
| H-5 | **2-step sign-in is not proven for every production admin.** The code is correct and tested, but each admin's enrolment has not been confirmed. |

**Medium**

- **Customers and suppliers are readable by all staff** (single farm document).
- **No rate limit on `submitInstallRequest` and `payOrderFee`.** `payOrderFee` only pushes STK once an order has a quoted fee and is not paid. Order ids are 72-bit random, which limits but does not remove abuse.
- **M-Pesa callbacks are unsigned.** The URL key is the only check.
- **The API key restriction is unconfirmed.**
- **No indexes file is under version control.**
- **No restore was performed in this audit.**

**Low**

- 4 moderate Dependabot alerts.
- The region probe is broken by Dependabot #24.
- The site publishes the repository root.
- `.firebaserc` defaults to production.

---

## 7. Backup and recovery verification

| Control | Status | Evidence |
|---|---|---|
| Coverage | Implemented; verified (unit) | `makeBackup` copies every collection except `BACKUP_SKIP` (below) |
| Schedule | Implemented; deployed | Weekly on Sunday at 02:40 Africa/Nairobi, with `retryCount: 2`. `dailyExport` runs at 03:15 only if enabled |
| Retention | Implemented | 26 kept by default (minimum 8, maximum 200). The 3 newest verified copies are always kept. Old copies are pruned only after a verified backup |
| Integrity | Implemented | SHA-256 recorded in `backupIndex`. The morning `backupHealthCheck` emails on a failure or a missed run |
| Access | Verified (rules) | `backups/` falls under the Storage catch-all deny for clients. Only the server and the owner's email receive copies |
| PITR | Requires owner configuration | Not readable from here |
| Off-project copy | Partly; owner configuration | Only the emailed attachment and an optional `dailyExport` to an owner-chosen bucket |
| Complete restore | Implemented but not verified in this audit | `docs/RECOVERY.md`; earlier drills in `docs/drills/` |
| Large records | Implemented | Backups stream per collection. The farm document is capped at 1 MiB by Firestore itself |
| Migration safety | Implemented | Writes go through `claimOnce` and merge (idempotent). `noMassDelete` blocks bulk wipes of the farm document |

### Data deliberately excluded from backups, and how each is recovered

| Excluded | Why | Recovery policy |
|---|---|---|
| `security` (password, PIN and 2-step secrets) | Secrets must not leave the project | Users reset passwords and re-enrol 2-step sign-in |
| `privateProfiles` (dates of birth, ID data) | Personal data kept out of emailed files | Re-entered by HR from paper records. Covered by PITR, if enabled |
| `sensorDevices`, `sensorLatest`, `sensorDays` | High-volume, regenerable readings and device keys | Devices re-registered. Readings resume |
| `rateLimits`, `signInFailures`, `eventClaims` | Short-lived counters | Rebuilt automatically |
| `farmsPublic`, `appUpdateFor` | Derived or public copies | Regenerated by functions |
| `backupIndex` | Describes the backups themselves | Rebuilt from the files in `backups/` |

---

## 8. Remediation plan

| Priority | Action | Production change? |
|---|---|---|
| High | H-1: protect `main` (require a PR, the "tests" check and up-to-date branches; no force-push) | GitHub setting only |
| High | H-2: review CSP reports for 2 weeks, then ship an enforcing CSP via a reviewed PR | Yes, needs approval |
| High | H-3: App Check in staging: register the key, probe with a debug token, watch metrics. Then add the production key in monitor mode. Enforce only after owner approval | Yes, needs approval |
| High | H-4: stop attaching the full backup to email (send a link or summary instead). Enable `dailyExport` to a separate bucket with a retention lock. Enable PITR | Yes, needs approval |
| High | H-5: confirm each admin's 2-step enrolment | No |
| Medium | Rate-limit `submitInstallRequest` and `payOrderFee` | Yes, needs approval |
| Medium | Confirm M-Pesa callbacks with a transaction-status query before crediting | Yes, needs approval |
| Medium | Move customers and suppliers out of `farms/kenokip` into role-limited documents | Yes, migration plan first |
| Medium | Restrict the API key. Export `firestore.indexes.json`. Do a quarterly staging restore drill | Console and repository |
| Medium | Run the 18 staging scenarios in section 5 | Staging only |
| Low | Pin the region probe to firebase-admin 13. Take patched `uuid` when available. Optionally publish only app files on Netlify | No |

---

## 9. Owner action checklist

- [ ] GitHub: add a ruleset protecting `main`
- [ ] Firestore: enable point-in-time recovery
- [ ] Google Cloud: restrict the browser API key to the site's referrers and the Firebase APIs
- [ ] App settings: configure `dailyExport` to a separate bucket
- [ ] Sign in as each admin and confirm the second step is required
- [ ] Rerun `weeklyDigest` deploy if the IAM error persists:
  ```
  set FUNCTIONS_DEPLOY_UNCHANGED=true
  firebase deploy --only functions:weeklyDigest --project kenokip-farm
  ```
- [ ] Scan a printed badge QR and report the result
- [ ] Firebase App Check: register the staging reCAPTCHA Enterprise key, then run the debug-token probe in staging
- [ ] Approve or decline: enforcing CSP; App Check monitor mode in production; backup-email change; rate limits
- [ ] Run the 18 staging scenarios, or approve a staging session to run them
- [ ] Do a restore drill into staging
- [ ] Drop the old stash in `pwa-build` when no longer needed

---

## 10. Final recommendation

### Ready with specific restrictions

**Evidence for running in production:**

- No Critical findings.
- Server-side role, 2-step and session checks on every privileged call.
- Firestore and Storage rules are deployed and tested.
- Webhooks are authenticated.
- Checksummed, retained and health-checked backups.
- All automated tests pass.
- Production is running the audited code.

**Why not "Ready for production" without restrictions:** five High items are open (section 6). The 18 staging scenarios and a restore drill have not been run. PITR, API key restriction and per-admin 2-step enrolment are unconfirmed.

**Restrictions until the High items are closed:**

1. Only the owner pushes or merges to `main`, and only after the tests pass.
2. Admin accounts must use 2-step sign-in, confirmed per person.
3. Keep a second, independent record of payroll and payments (for example the M-Pesa statement) until PITR or an off-project export is confirmed.
4. Do not grant new staff any admin, finance or HR role until their access has been tested in staging.
5. Delete old emailed backups from the mailbox, and protect that mailbox with 2-step sign-in.

This report does not claim the app is secure or fully production-ready. It records what was verified, what was not, and what remains.
