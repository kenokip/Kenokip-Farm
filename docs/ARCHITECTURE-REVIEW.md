# Kenokip Farm — infrastructure audit and architecture review

**Date:** 17 December 2026
**Scope:** the code on `main` at commit `0f012ad` ("Pay a bank via M-Pesa and card payment links"), plus the Firebase settings that can be read from the repository.
**Status:** findings and a proposed plan, written on 17 December 2026. Nothing in production was changed while preparing it. **Updated 19 December 2026**: the P0 and most P1 fixes have since been made and deployed. See "Where things stand now" below.

How to read it:

- ✅ **Implemented**: exists in the code today, and was checked by reading it or by the automated tests.
- 🟡 **Partly implemented**: exists, but with a gap that is described.
- 🔲 **Recommendation**: does not exist yet. Proposed only.
- ❓ **Needs checking in a console**: can't be seen from the repository (Firebase, Google Cloud or Netlify settings). Section 13 lists these.

---

## Contents

1. [Summary](#1-summary)
2. [Existing architecture](#2-existing-architecture)
3. [Repository and infrastructure audit](#3-repository-and-infrastructure-audit)
4. [Firebase database structure assessment](#4-firebase-database-structure-assessment)
5. [Security findings by severity](#5-security-findings-by-severity)
6. [Proposed architecture](#6-proposed-architecture)
7. [Firestore security rules strategy](#7-firestore-security-rules-strategy)
8. [Roles and permissions](#8-roles-and-permissions)
9. [Cloud Functions architecture](#9-cloud-functions-architecture)
10. [Netlify deployment plan](#10-netlify-deployment-plan)
11. [Backup and disaster recovery](#11-backup-and-disaster-recovery)
12. [Roadmap](#12-roadmap)
13. [Costs and scaling](#13-costs-and-scaling)
14. [What could not be checked from here](#14-what-could-not-be-checked-from-here)

---

## 1. Summary

The platform is in good shape for a single farm with a small team. Several protections are already in place:

- Access is enforced by database rules, not just hidden in the app.
- Payroll and money records are kept in separate, protected storage.
- Secrets are kept in Google Secret Manager.
- 271 automated checks pass, including 83 security-rule and backend tests run in the official Firebase emulator.

**No critical vulnerability was found.** There are no exposed secrets in the repository, nothing readable by the public that shouldn't be, and no way for a stranger to write data.

The most important problems:

1. **Backups miss important data.** The weekly backup does not include the Finance ledger (`finance/kenokip`), staff records (attendance, leave, duties, reviews, HR details), the team list or the audit log. Errors while copying are silently skipped. The operations guide currently says the backup holds "everything", which is wrong.
2. **Payment webhooks accept any caller if their secret is not set.** If `MPESA_WEBHOOK_SECRET` is missing, the webhook check lets every caller through (it "fails open").
3. **Staff permissions apply to whole lists, not to individual records.** A farmhand allowed to edit `flock`, or a vet allowed to edit `healthRecords`, can rewrite or empty the whole list, including other people's history. No server-side record of farm-record changes would show who did it.
4. **There is no staging environment.** Netlify deploy previews, local testing and production all use the same live Firebase project and data.
5. **App Check is not used.** Public endpoints (job applications, contact form, installation orders, password reset) are open to scripts, with only partial rate limits.

All of these can be fixed without rewriting the app or changing database. Section 12 orders the work.

### Where things stand now (19 December 2026)

The findings below describe the code as it was on 17 December. Since then, two changes were reviewed, tested and merged (pull requests #3 and #4), and the owner has deployed them. "Deployed" here means the owner reported running the deploy; it was not checked from the Firebase console as part of this review.

**Are the Firebase rules secure?** Yes, for a single farm with a small team. No critical issue was found then or since. Every role is enforced by the database rules, not just hidden in the app, and 148 rule and backend tests pass in the official Firebase emulator. They also run automatically on GitHub for every change. Remaining weaknesses, in order of importance:

1. Staff permissions still apply to whole lists, not individual records (H3). This is now limited: staff can remove at most 5 records per save, and the server logs who changed what, with copies of removed records. The full fix is moving lists into per-record collections (below).
2. App Check is built in but not switched on yet, so scripts can still call the public endpoints (H5).
3. The main sign-in is password only; multi-factor protects only the Finance portal (M5).
4. The team list shows emails and phone numbers to every team member (L1).

**Does the database structure need changes?** Not urgently, and Firestore should stay. The one structural limit is that animals, eggs, feed, health and similar lists all live in a single farm document. That document is capped at 1 MiB, every save rewrites it, and permissions can only be set per list. Money, HR, payroll, messages and sensors already use one document per record, and the money move proved this can be done safely on live data. The recommended next structural step is to move `healthRecords`, then animal profiles, then daily logs into their own collections, one approved move at a time (section 6.2, roadmap P2).

**What should be fixed before adding new features?**

| Item | Why first | Who |
| --- | --- | --- |
| Create the staging (test) project | New features can then be tried without touching real data. The app already supports it ([SETUP-STAGING.md](setup/SETUP-STAGING.md)). | Owner, about 15 minutes |
| Turn on point-in-time recovery, restrict the web API key | Cheap protection against data loss and misuse of the key. | Owner, console |
| Switch on App Check (monitor, then enforce) | Blocks scripted abuse of public forms and endpoints. | Owner adds the key; enforce after 1–2 weeks |
| Daily managed export plus a restore drill (roadmap 14) | Weekly backups exist and are complete now, but the app's Restore puts back only the farm document; other collections would be restored by hand from the backup file. | To do |
| Any feature that adds large lists (photos, animal histories) | Should go into its own collection, not the farm document. | Design rule |

### Progress since the review

| Item | Status |
| --- | --- |
| M6: 4 December rules, functions and webhook URLs | Confirmed deployed. |
| H2: webhooks and payment requests refuse callers when the secret is missing | Deployed (PR #3). Both secrets confirmed set. 20 unit checks. |
| H1: backup copies every collection except deliberate skips (secrets, dates of birth, raw sensor data), pages through large collections, and reports errors | Deployed (PR #3). 18 emulator checks. App restore still covers the farm document only. |
| M1: only owner and co-admin can change farm settings; staff keep categories; language and display currency are per phone for staff | Deployed (PR #4). Emulator and browser checks. |
| Staff deletes: found while testing M1, staff deletes into Trash were being refused by the rules | Fixed and deployed (PR #4): allowed per Settings → Security "Who can delete", up to 5 records per save. |
| H3 (partly): mass-delete guard. Staff can't shrink any animal, egg, feed, health, customer or inventory list by more than 5 at once | Deployed (PR #4). Per-record collections remain the full fix (P2). |
| M2: record photos limited per type (expense / health / animal) by job; uploader recorded; no overwriting | Deployed (PR #4). |
| M3: server-side change log for the farm record, money, HR details and reviews, with copies of removed records | Deployed (PR #4, `functions/audit.js`). 15 unit checks. |
| M4: `voiceCallback` refuses callers without the webhook secret | Deployed (PR #4). If voice calls are used, the Africa's Talking URL needs `?key=`. |
| L3: security headers | Live with PR #4 (`netlify.toml`). Content policy is report-only for now. |
| H5: App Check | Built in (app and order pages), **off** until the owner sets a reCAPTCHA site key; see [APPCHECK-REPORT.md](APPCHECK-REPORT.md). |
| H4: staging and automatic tests | Tests run on GitHub for every change (498 checks after Phase 2B). The test-copy switch is built in; the staging project isn't created yet. |
| Point-in-time recovery, web API key restriction (L4) | Owner's console steps; not yet confirmed. |
| Still open | Daily export and restore drill (14), multi-factor sign-in (M5), team-list contact details (L1), dependency upgrades (L5), function region (L6), per-record collections (P2). |

**Phase 2B (19 December 2026, on the branch, not merged or deployed).** Full report: [PHASE-2B-REPORT.md](PHASE-2B-REPORT.md).

| Item | Status |
| --- | --- |
| Restore of every backed-up collection (was: farm record only), with preview, safety backup and read-back check | Deployed 20 Dec 2026 (confirmed in the live app). Staging drill: full restore 62/62 verified; emulator drills 95/95 and 4,507/4,507. |
| Backup verification after every save; daily managed export; morning health check with email alerts | Done in code. Export needs the owner's bucket ([RECOVERY.md](RECOVERY.md)). |
| M5: 2-step sign-in for owner / admins / money handlers, enforced in rules, storage and functions, with recovery codes and an emergency tool | Done in code, off by default ([MFA.md](MFA.md)). |
| H5: App Check switch for functions (off), monitoring and enforcement plan | Done in code ([APP-CHECK-AND-API-KEY.md](APP-CHECK-AND-API-KEY.md)). |
| L4: API key restriction list and checklist | Written; owner applies it. |
| H4: staging seed tool, environment switching, separation checks | Done; the staging project is still to be created by the owner. |
| L1, L3, L5, L6, P2 | Planned in [PLAN-NEXT.md](PLAN-NEXT.md). |

--- | --- |
| H2: webhooks refuse callers when the secret is missing; payment requests don't start without it | Done in code, with 20 unit checks. **Not live until functions are deployed**: check the secrets are set first (OPERATIONS.md). |
| H1: backup copies every collection except deliberate skips, pages through large collections, and reports errors; the app marks incomplete or older backups | Done in code, with 18 emulator checks. **Not live until functions and the app are deployed.** |
| H2, H1 | **Live** (merged as PR #3 and deployed by the owner). |
| Point-in-time recovery, web API key restriction | Console settings for the owner; steps were given separately. |
| M1: only owner and co-admin can change farm settings; staff keep categories; language and display currency become per-phone for staff | Done in code and rules, with emulator and browser checks. Not live until rules and the app are deployed. |
| Staff deletes (found while testing M1): staff deletes into Trash were being refused by the rules | Fixed: staff may delete per Settings → Security "Who can delete", up to 5 records per save. |
| Mass-delete guard: staff can't shrink any animal, egg, feed, health, customer or inventory list by more than 5 at once | Done in rules, emulator checks. |
| M2: record photos limited per type (expense / health / animal) by job; uploader recorded; no overwriting | Done in storage rules and the app, emulator checks. |
| M3: server-side change log for the farm record, money, HR details and reviews, with copies of removed records | Done (`functions/audit.js`), 15 unit checks. Not live until functions are deployed. |
| M4: `voiceCallback` refuses callers without the webhook secret | Done, unit checks. If voice calls are used, add `?key=` to the Africa's Talking URL. |
| H5: App Check | Built in, **off** until a site key is set in `farm.config.js`; then monitor-only until enforced service by service ([APPCHECK-REPORT.md](APPCHECK-REPORT.md)). |
| Security headers | `netlify.toml`: frame, HTTPS, MIME, referrer, permissions; content policy in report-only mode; no-cache for `sw.js` and `index.html`. |
| H4: staging and automatic tests | Tests run on GitHub on every push/PR (`.github/workflows/tests.yml`). Test-copy switch built in; the owner creates the test project ([SETUP-STAGING.md](setup/SETUP-STAGING.md)). |

---

## 2. Existing architecture

```mermaid
flowchart LR
  subgraph Users
    O[Owner / co-admin]
    S[Staff phones<br/>supervisor · farmhand · vet<br/>financial · technician]
    V[Visitors<br/>guest view · careers · orders]
  end

  subgraph GitHub
    R[kenokip/Kenokip-Farm<br/>main branch]
  end

  subgraph Netlify
    N[Static site<br/>index.html · app.js 1.5 MB · styles.css<br/>sw.js offline cache · videos 37 MB]
  end

  subgraph Firebase["Firebase project: kenokip-farm (one project)"]
    A[Authentication<br/>email + password<br/>custom claims: role, jobTitle]
    F[(Firestore eur3<br/>farms/kenokip = one big document<br/>+ ~50 other collections)]
    ST[(Cloud Storage<br/>photos · CVs · backups · archives)]
    FN[Cloud Functions gen2, Node 22<br/>us-central1 · ~140 functions<br/>111 callable · 15 webhooks · 8 scheduled · 3 triggers]
    H[Firebase Hosting<br/>webhook URLs only]
    SM[Secret Manager<br/>~30 secrets]
  end

  subgraph Outside services
    D[Safaricom Daraja<br/>STK · C2B · B2C · B2B]
    I[IntaSend<br/>bank payouts · card links]
    G[Gmail SMTP]
    AT[Africa's Talking<br/>SMS · WhatsApp · voice]
    E[ESP32 sensor box]
    FCM[Push · FCM]
  end

  R -- auto deploy on push --> N
  R -. manual: firebase deploy .-> FN
  O & S & V --> N
  N --> A
  N <--> F
  N --> ST
  N -- callable --> FN
  FN --> F & ST
  FN --> SM
  D & I -- webhooks --> H --> FN
  FN --> D & I & G & AT & FCM
  E -- HTTPS + device key --> FN
```

**How it works today:**

- **App:** the browser app reads and writes `farms/kenokip` directly. A merge-on-save transaction stops two people overwriting each other, and changes made offline are queued on the device.
- **Money:** income and expenses live in `incomes/` and `expenses/`, one document per record. The Finance ledger, payroll, messages, team accounts, payments and anything involving a secret go through Cloud Functions only.
- **Deploys:** two separate routes. Netlify deploys the web app automatically when `main` changes. Rules, functions and Hosting are deployed by hand from a computer with `firebase deploy`.

---

## 3. Repository and infrastructure audit

### 3.1 Technology

| Item | Finding | Status |
| --- | --- | --- |
| Framework | No framework and no build step. Plain HTML, CSS and JavaScript (ES5 style) in one `app.js` of 18,854 lines (1.5 MB). | ✅ works · debt: size |
| Firebase web SDK | v10.14.1 "compat" (namespaced) build, six bundles loaded from gstatic. | 🟡 supported, but two major versions behind; compat bundles are larger |
| Backend | Cloud Functions gen2, Node 22 (`firebase.json`). `functions/package.json` still says `"node": "20"`. | 🟡 mismatch to tidy |
| Backend libraries | `firebase-functions ^6.1`, `firebase-admin ^12.6`, `nodemailer`, `@simplewebauthn/server`, `node-fetch@2`, `dotenv` | 🟡 the deploy warns `firebase-functions` is outdated; `node-fetch` isn't needed on Node 22 |
| Offline | `sw.js` caches the app; `CACHE_NAME` is raised with every change | ✅ |
| Tests | `tests/` holds Playwright end-to-end tests with a stand-in Firebase, plus the Firebase emulator for rules and backend tests. `node run-all.js --rules`: **271 passed, 0 failed** on 17 Dec 2026 | ✅ |
| Continuous integration | No `.github/workflows`. Tests run only when someone starts them by hand. | 🔲 |

### 3.2 Folder structure

The layout is clear (`docs/`, `functions/`, `tests/`, `brand/`, `images/`, `videos/`). Housekeeping items:

- `SETUP-EMAIL.md`, `SETUP-PAYROLL.md` and `SETUP-SENSORS.md` are in the root folder. `docs/setup/SETUP-SENSORS.md` also exists, so there are two copies to keep in sync.
- `index.html` contains a block of sample data (`app-state`: example flock, eggs, expenses, incomes) used before sign-in or in local mode. It is labelled "Sample entry". Confirm it can never be saved to the cloud (section 14).
- `functions/` contains one-off scripts (`test-b2c.js`, `test-balance.js`, `registerC2BUrls.js`, `check-cert.js`). They are uploaded with every deploy but not exported as functions, so there's no exposure. They would be tidier in `functions/scripts/`.
- `googlea7ba35f3616c7b85.html` is a Google site-verification file. It is expected.

### 3.3 Modules that exist today

All of these are ✅ (present in the code and covered by tests):

- **Dashboard:** whole-farm view, plus per-sector workspaces (dashboards, menus and targets).
- **Animals:** Poultry (batches, brooding, eggs, guinea fowl), Dairy cattle (herd, breeding, calving, milk use), Goats & sheep, Pigs, Rabbits, Horses, custom types. Each has an individual register and profiles; ducks, turkeys and geese are kept as groups.
- **Care and production:** Animal health, Breeding, Production, Feed, Inventory, Crops.
- **Money:**
  - Income and expenses, suppliers, credit sales, invoices, outstanding balances.
  - Finance portal with an approval workflow.
  - M-Pesa: STK Push, C2B, B2C and B2B (paying a bank via Paybill).
  - IntaSend bank payouts and card payment links.
  - Payroll with payslips.
- **Team:** roles, permissions, attendance and shifts, leave, duties, performance reviews, HR details, messages, birthdays and kudos.
- **Recruitment:** job adverts, applications with CV upload, contact form.
- **Sensors:** ESP32 readings, alerts, watchdog, lights schedule.
- **Reports:** management reports with Excel and PDF export, monthly report, weekly digest and daily or weekly summaries.
- **Kem AI:** a built-in assistant and "insights" card. It works **inside the app, from rules**. It doesn't call any outside AI service, so no farm data leaves the system. That also means it can't answer open-ended questions.
- **Installations:** order page, admin page and licence checks for selling the app to other farms.

### 3.4 Firebase configuration in the app

- The Firebase web config (`apiKey`, project id) is written into `app.js`, `order.html` and `order-admin.html`. **This is normal.** A Firebase web API key isn't a secret; access is controlled by rules. Still, restricting the key to your own domains is good practice (finding L4).
- `farm.config.js` holds the farm id (`kenokip`) and an optional licence key. That makes it the one file to change when installing the app for another farm.

### 3.5 Netlify

- There is no `netlify.toml`, `_headers` or `_redirects`. Deploy settings live only in the Netlify dashboard ❓.
- No security headers are set: no Content-Security-Policy, no protection against framing (X-Frame-Options or `frame-ancestors`), no Referrer-Policy and no Permissions-Policy.
- No cache rules are set. Netlify's defaults work, and the service worker handles updates.
- **Deploy previews** (one link per pull request) run the new code against the **production** Firebase project.

### 3.6 Settings and secrets

- **Web app:** no build-time settings. The Firebase config is fixed in the code (section 3.4).
- **Functions:** secrets are declared with `defineSecret` and kept in Secret Manager. That covers about 30: Daraja (Till and Paybill keys, passkeys, initiator, certificate), the webhook secret, IntaSend, Gmail, SendGrid, Africa's Talking and the receipt signing key. ✅
- `functions/.env.example` and `functions/c2b.env.example` are templates only.
- A search of all tracked files found no real keys, private keys or service-account files. ✅
- Whether each secret is actually set in production can't be seen from here ❓. This matters for finding H2.

### 3.7 Backend functions

There are about 140 functions in one codebase, all in `us-central1`:

| Kind | Count | Examples |
| --- | --- | --- |
| Callable (signed-in calls from the app) | 111 | staff accounts, finance approvals, payroll, backups, M-Pesa, sensors setup |
| Webhooks (HTTP) | 15 | Daraja callbacks (protected by a shared secret in the URL), IntaSend (secret), `sensorIngest` (per-device key), `voiceCallback` (**no check**) |
| Scheduled | 8 | weekly backup, weekly digest, daily/weekly summary, birthdays, sensor watchdog and water check, notification clean-up |
| Database triggers | 3 | `publishPublicFarm`, `onLeaveRequest`, `onDutyWrite` |

Two weaknesses showed up in the deploy on 2 December:

- **Rate limits.** Deploying about 140 functions at once hit Google's limit on changes per minute (HTTP 429 errors). One function (`weeklyDigest`) was left half-updated until it was redeployed. This will happen again on every full deploy.
- **Regions.** The database is in `eur3` (Europe) and the functions are in `us-central1` (USA). Every function call crosses the Atlantic twice, adding about 100–200 ms. The deploy warns about this for the trigger functions.

### 3.8 Technical debt, ranked

1. **The single farm document.** Nearly all daily records sit in one 1 MiB document, `farms/kenokip`. Section 4 explains why.
2. **One 1.5 MB `app.js`.** Hard to review, and the whole file is downloaded again after every change.
3. **About 140 functions in one codebase.** Slow, rate-limited deploys (see 3.7).
4. **No CI and no staging.**
5. **Out-of-date dependencies.** Firebase web SDK 10 compat and `firebase-functions` 6.
6. **Region split** between Europe and the USA.

---

## 4. Firebase database structure assessment

### 4.1 Current layout

```
farms/kenokip                 ← ONE document holding most farm records as arrays:
                                flock, broodings, eggs, eggLosses, feedLogs, feedStock,
                                healthRecords, livestock (+ individual animals), crops,
                                inventory, customers, suppliers, settings (incl. farm rules,
                                prices, pay day, work start, vaccine schedule), …
farmsPublic/kenokip           ← cleaned copy for visitors (rebuilt by a function on every save)
finance/kenokip               ← ONE document: Finance portal ledger (functions write only)

incomes/{id}, expenses/{id}   ← one doc per record (since the Dec 2026 money move)
staffProfiles/{uid}, attendance/{date_uid}, leaveRequests, duties, performanceReviews
payrollEmployees/{id}(/salaryHistory), payslips, meta/payrollSettings
users/{uid}, messages, notifications, appUpdateFor/{uid}
auditLog, accessLogs, securityEvents, receiptLog, emailLog, pendingSignoffs
c2bLog, mpesaQueries, b2bPayments, bankPaybillSeen, cardPayments, meta/paymentSettings
sensorLatest, sensorDays, sensorAlerts, sensorDevices, sensorSettings
jobs, applications, contactMessages, announcements, archives/{year}
security/{uid}, privateProfiles/{uid}, meta/roles, rateLimits   ← functions only
meta/* (farmProfile, farmProfilePrivate, contactInfo, permissions, securitySettings,
        backupSettings, summarySettings, appUpdate)
```

### 4.2 Assessment

| Topic | Finding |
| --- | --- |
| **Size ceiling** | Firestore documents are limited to 1 MiB. Settings → Backup & data shows how full the farm document is, and the **archive-a-year** feature moves old eggs, feed, health and money records out. ✅ This is a workaround, though. Individual animal profiles, photos and longer health histories will keep growing the document. |
| **Reads** | Each save rewrites the farm document, and every open device downloads the **whole** document again (1 read each, but up to 1 MiB of data). `publishPublicFarm` then reads it and writes `farmsPublic`. At a team of about 10 this is cheap; the cost is mobile data on staff phones rather than money. |
| **Permissions** | Rules can only say *which lists* a job may change. They can't say *which records* it may change (finding H3), or which sector (no "dairy only" staff). |
| **History** | There is no server-side record of who changed what in the farm document. The `auditLog` is written by the app itself (finding M3). |
| **Validation** | The rules check field types and lengths for money, attendance, leave, duties and reviews ✅. The rules can't check the arrays inside the farm document, so a malformed record from an old app version can get in. The app's merge logic keeps this tidy in practice. |
| **Relationships** | Links use ids (an animal's id in health records, a customer id on a sale, an income id on a milk sale). A record is never archived while another record still points at it ✅. Nothing on the server enforces this. |
| **Indexes** | There is no `firestore.indexes.json`, and the app's queries are simple (single-field or `where` on `uid`). Any composite index made in the console isn't tracked in git ❓. |
| **Separate collections** | Money, HR, payroll, messages and sensors already use one document per record. This is the right pattern, and the money move proved it can be done safely on live data. |

**Conclusion:** keep Firestore, but move more lists out of the farm document, starting with the ones that grow fastest or need tighter access (section 6.2). No other database is justified at this scale.

---

## 5. Security findings by severity

Severity reflects how much harm a finding could do to *this* farm and how likely it is, not a generic score.

### Critical

None found.

### High

| # | Finding | Evidence | Risk | Fix |
| --- | --- | --- | --- | --- |
| **H1** | **Backups are incomplete and fail silently** | `functions/farmsettings.js` `makeBackup()` copies `farms/kenokip`, six `meta` documents and eight collections (`payrollEmployees`, `payslips`, `jobs`, `applications`, `contactMessages`, `announcements`, `incomes`, `expenses`). It leaves out `finance/kenokip`, `salaryHistory`, `staffProfiles`, `attendance`, `leaveRequests`, `duties`, `performanceReviews`, `users`, `auditLog`, payment records and sensor settings. Each collection is capped at 5,000 documents, and errors are swallowed (`catch (e) {}`). | If the Finance ledger or HR records are lost or damaged, there's no backup to restore from. Expenses past 5,000 would be cut off without warning. | Back up every collection, report errors in the backup's metadata and in the app, remove the silent cap, and turn on managed Firestore protection (section 11). Correct the wording in OPERATIONS.md. |
| **H2** | **Payment webhooks accept any caller if their secret is missing** | `functions/index.js` `webhookKeyMatches()`: `if (!configured) return true`. This covers the STK, C2B, B2C, B2B, balance and status callbacks. | If `MPESA_WEBHOOK_SECRET` isn't set, anyone who knows the URLs could post fake "payment received" or "payout completed" messages into Finance. | Check now that the secret is set ❓. Then change the check to refuse callers when it isn't set, and show a warning in the app. Make the same check for `INTASEND_WEBHOOK_SECRET`. |
| **H3** | **Staff write permissions apply to whole lists** | `firestore.rules` `jobAllowedFarmKeys()` lets a farmhand change `flock`, `livestock`, `healthRecords`, and so on. The rules can't limit *which* records. | One farmhand account (a lost phone, a former employee whose login wasn't removed, or misuse) can delete or rewrite every flock, animal or health record, including other people's. Recovery depends on the weekly backup, and there's no server-side record of who did it. | Short term: add a server-side change log (a trigger compares old and new farm documents and records who changed what), and lock destructive saves, e.g. refuse a save that removes more than N records. Long term: move these lists into per-record collections (section 6.2). |
| **H4** | **No staging environment** | `.firebaserc` has only `kenokip-farm`. Netlify deploy previews and `localhost` use the live project. | Untested app code or rules run against real farm data. The only safe place to test today is the emulator suite (which does exist). | Create a separate `kenokip-farm-staging` Firebase project and point deploy previews and a `staging` branch at it (section 10). |
| **H5** | **No App Check** | No `appCheck` anywhere in `app.js` or `functions/`. | Scripts can call Firestore and functions directly. The rules still apply, so this mostly means spam and cost on the public endpoints: `submitApplication` and `submitContact` have per-IP limits, but `submitInstallRequest`, `verifyReceipt` and `checkLicense` should be checked ❓. | Add App Check with reCAPTCHA Enterprise. Watch it in monitoring mode for two weeks, then enforce it on Firestore, Storage and callables. Exempt the webhooks and `sensorIngest`, which use their own keys. |

### Medium

| # | Finding | Evidence | Fix |
| --- | --- | --- | --- |
| **M1** | **Every team role can change farm settings** | `farmWriteAllowed()` always allows `settings` and `version`, and `settings.rules` holds egg and milk prices, pay day, work start time and the vaccine schedule. The app hides these screens from staff, but the rules allow the change. | Allow `settings` changes for admin-level roles only. Keep a small staff-editable part (e.g. display preferences) separate. Test in the emulator first. |
| **M2** | **Photo attachments are open to every team member** | `storage.rules` `attachments/{type}/{id}`: any team member can read, replace or **delete** any attachment, including expense receipt photos that are now hidden from those staff in the database. | Rules per type: expense photos for money roles only, health photos for health roles, and deletion for admin-level roles. Log deletions. |
| **M3** | **The audit log is written by the app, not the server** | The `auditLog` create rule binds the entry to the user's uid ✅, but a modified app can simply not write one. | A server-side trigger for farm-document, money and HR changes (see H3). Keep the app's entries for context. |
| **M4** | **`voiceCallback` has no authentication** | `functions/index.js` around line 2298: anyone can call it. It reads `users` and returns the team's call extensions, and logs the whole request body. | Check Africa's Talking's caller details or a secret in the URL, and stop logging full request bodies. |
| **M5** | **Sign-in is email and password only** | The authenticator app (TOTP) and fingerprint unlock protect the **Finance portal**. They don't protect the main sign-in, so the owner account can be opened with a password alone. | Short term: a strong unique password and a recovery plan. Optional: upgrade to Firebase Authentication with Identity Platform for multi-factor sign-in on admin accounts (has a cost; check pricing). |
| **M6** | **The 4 December changes need their own deploy** | Commit `0f012ad` added rules (`b2bPayments`, `bankPaybillSeen`, `cardPayments`, `meta/paymentSettings`), new functions and three new Hosting rewrites. The 2 December deploy came before it. | Check in the console ❓, then run `firebase deploy --only firestore,storage,functions,hosting`. The `hosting` part is needed for the new webhook URLs. |

### Low

| # | Finding | Fix |
| --- | --- | --- |
| L1 | The team list (`users`) is readable by every team member, including emails and phone numbers. This is used for messaging. | Keep only the fields messaging needs in `users`, and move contact details to `staffProfiles`. |
| L2 | Profile photos are readable by anyone with the link. | Acceptable (this is a choice recorded in `storage.rules`). Revisit if photos become sensitive. |
| L3 | No security headers on Netlify. | Add a `netlify.toml` with CSP, `frame-ancestors 'none'`, Referrer-Policy and Permissions-Policy (section 10). |
| L4 | The web API key isn't restricted to your domains ❓. | Google Cloud console → Credentials → restrict the key to the Netlify domain, the custom domain and `localhost`. |
| L5 | Out-of-date dependencies (section 3.8). | Upgrade on the staging project, with the test suite. |
| L6 | Functions are in the USA, the database in Europe. | Put new functions in `europe-west1`. Move existing webhooks only with a planned URL change at Safaricom. |

### Already well protected ✅

These were checked by the emulator tests.

- **Accounts:** users without a team role are refused everywhere. Public sign-up should be off too (go-live step 5); confirm this ❓.
- **Payroll and the Finance ledger:** written by functions only, and readable by the people they belong to.
- **Money records:** staff see and change only their own.
- **Personal data:** 2FA secrets and dates of birth can't be read by the app at all.
- **Messages:** sender and readers are checked, and nobody can fake a "from".
- **Sensors:** each device has its own hashed key.
- **Financial safety:** payouts need a PIN, there is a lockout after failed attempts, receipts are signed, and the owner approves finance entries.

---

## 6. Proposed architecture

GitHub, Netlify, Firebase Authentication, Firestore, Storage and Cloud Functions all stay. The changes add a staging copy and CI, move data out of the single farm document step by step, move sensitive writes and the audit trail to the server, and put a protective layer in front of public endpoints.

```mermaid
flowchart LR
  subgraph GitHub
    PR[Pull request] --> CI[GitHub Actions<br/>unit + e2e + rules emulator]
    CI --> M[main]
    ST2[staging branch]
  end

  subgraph Netlify
    NP[Deploy previews + staging site]
    NL[Production site<br/>netlify.toml: security headers, caching]
  end

  subgraph FS["Firebase: kenokip-farm-staging"]
    SDB[(Firestore + Storage<br/>test data only)]
    SFN[Functions · Daraja sandbox]
  end

  subgraph FP["Firebase: kenokip-farm (production)"]
    AC[App Check<br/>reCAPTCHA Enterprise]
    AU[Auth + claims<br/>role · jobTitle · sectors]
    DB[(Firestore<br/>per-record collections<br/>by sector)]
    STG[(Storage<br/>per-type rules)]
    subgraph Functions["Functions by codebase"]
      F1[core: team, settings, backup]
      F2[payments: M-Pesa, IntaSend, finance]
      F3[people: HR, payroll, recruitment]
      F4[ops: sensors, notices, reports, AI insights]
      F5[audit triggers]
    end
    PITR[PITR 7 days + daily managed export]
  end

  BK[(Backup bucket<br/>separate project, locked)]

  ST2 --> NP --> FS
  M --> NL --> AC --> AU & DB & STG & Functions
  M -. CI deploys rules/functions after approval .-> FP
  DB --> F5 --> DB
  PITR --> BK
```

### 6.1 Principles

1. **The server has the final say on anything that matters.** Money, payroll, roles, deletions, settings and audit go through rules or functions. The app's job is to show and collect data.
2. **One document per record** for anything that grows or needs per-person or per-sector access.
3. **Every sensitive change leaves a record on the server** with who, when, what changed, and the old and new values.
4. **Nothing reaches production until it has passed tests:** CI runs the existing 271 checks, then staging, then a production deploy.
5. **Backups go somewhere the farm project itself can't delete.**

### 6.2 Moving data out of the farm document

The money move made a backup first, copied the records, checked them, then removed the originals. That method worked on live data, so the same method would be used one list at a time, with your approval before each move:

| Order | List | Why first |
| --- | --- | --- |
| 1 | `healthRecords` | Grows fastest per animal, needs vet/supervisor rules, and holds medical history |
| 2 | Individual animal profiles (`livestock` animals, weights) | Per-sector access; photos and weight histories grow |
| 3 | `eggs`, `feedLogs`, milk logs | Daily entries, the bulk of the document's size |
| 4 | `flock`, `broodings`, `crops`, `inventory`, `customers`, `suppliers` | Smaller; move when convenient |
| Stays | `settings` and small lookup lists | Small, read on every page |

Each moved record gets `sector` (`poultry`, `dairy`, `horses`, `goats_sheep`, `pigs`, …), `createdBy`, `updatedBy` and `updatedAtMs`. New sectors need no code change in the rules: they become a new value of `sector`.

---

## 7. Firestore security rules strategy

**Now (no data move needed):**

1. `settings` changes go to admin-level roles only (M1).
2. A "no mass delete" guard on the farm document, rejecting a staff save that shrinks a list by more than a set number of records (H3).
3. A rule that writes must come from the current app version, so an old app copy can't save after a format change. This is already done for money with `moneyStaysOut`; extend it as other lists move.
4. Per-type Storage rules for attachments (M2).

**After lists move (one document per record):**

```
function inMySector(d)   { return isAdminLevel() || d.sector in request.auth.token.get('sectors', []); }
function canWriteList(l) { return l in jobLists(request.auth.token.get('jobTitle','')); }
function ownOrLead(d)    { return d.createdBy == request.auth.uid || teamLead(); }

match /healthRecords/{id} {
  allow read:   if isTeam() && inMySector(resource.data);
  allow create: if canWriteList('health') && inMySector(request.resource.data)
                && request.resource.data.createdBy == request.auth.uid && validHealth(request.resource.data);
  allow update: if canWriteList('health') && inMySector(resource.data) && ownOrLead(resource.data)
                && request.resource.data.createdBy == resource.data.createdBy;
  allow delete: if isAdminLevel();          // staff archive instead of deleting
}
```

**How rule changes are made safe:**

- Every rule has emulator tests. 83 exist today, in `tests/rules/`.
- CI blocks a merge if a rule test fails.
- Rules go to staging first, then production.
- The rules are never deployed untested.

---

## 8. Roles and permissions

### 8.1 Current matrix ✅

This is what the code enforces today, in the app and in the rules. It is also in OPERATIONS.md.

| Area | Owner | Co-admin | Financial | Supervisor | Farmhand | Vet | Technician |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Poultry, livestock, crops, feed, production | ✅ | ✅ | — | ✅ | ✅ | — | — |
| Animal health | ✅ | ✅ | — | ✅ | — | ✅ | — |
| Breeding, inventory | ✅ | ✅ | — | ✅ | ✅ | ✅ | — |
| Income, expenses, suppliers, invoices | ✅ | ✅ | ✅ | suppliers; own sales/costs | own sales/costs | — | — |
| Finance portal & M-Pesa | ✅ | view & record | view & record | — | — | — | — |
| Sending money | ✅ | — | — | — | — | — | — |
| Payroll | ✅ | if allowed | if allowed | own payslips | own | own | own |
| Attendance / duties | all | all | self | all | self | self | self |
| Leave, reviews, HR details | all | all | own | own | own | own | own |
| Sensors | configure | configure | — | view | view | view | configure |
| Recruitment (jobs, applications) | ✅ | ✅ | — | — | — | — | — |
| Team accounts & roles | ✅ | accounts | — | — | — | — | — |
| Backups, restore, archives | ✅ | view | — | — | — | — | — |

### 8.2 Proposed additions 🔲

| Addition | How |
| --- | --- |
| **Sector access** | New custom claim `sectors: [...]`, set by the owner in Team → Manage team, e.g. a dairy farmhand gets `['dairy']`. Empty means all sectors, so nobody loses access on day one. Enforced in rules once lists are per-record (section 7). Until then, the app filters menus only, and the report will say so plainly. |
| **Settings** | Owner and co-admin only (M1). |
| **Deleting farm records** | Staff can archive or void records; permanent deletion for admin-level roles only. |
| **Owner-only actions** | Payouts, roles, restoring backups, money move, deleting accounts. These stay owner-only and also get a server-side audit record. |
| **Read-only auditor / accountant** (optional) | A new `jobTitle: 'auditor'`: reads finance, money and reports, and can write nothing. |

---

## 9. Cloud Functions architecture

**Today:** about 140 functions in one `default` codebase, in `us-central1`, sharing `index.js` (2,052 lines) plus modules.

**Proposed (same code, regrouped):**

| Codebase | Contents | Why |
| --- | --- | --- |
| `core` | team accounts, permissions, settings, backup/archive, money move, publish public farm | Changes rarely; deploy separately |
| `payments` | Daraja, IntaSend, finance approvals, receipts, finance guard | Most sensitive; deploy with extra care and its own tests |
| `people` | HR triggers, payroll, careers, birthdays, kudos, messages | |
| `ops` | sensors, notices/summaries, reports, future AI insights | |
| `audit` 🔲 | `onDocumentWritten` triggers on the farm document, money, HR and payroll that write `auditLog` entries with old and new values | Fixes H3 and M3 |

Each codebase deploys on its own (`firebase deploy --only functions:payments`). That ends the 429 rate-limit failures seen on 2 December and lowers the chance of breaking payments while changing HR.

Rules applied in every codebase:

- **Fail closed:** a missing secret means refuse the request, not allow it (H2).
- **App Check enforced** on callables (`enforceAppCheck: true`), after the monitoring period.
- **Who can call what:** every callable checks the custom claim before doing anything. This is ✅ already, through `requireAuth` and `requireTeam`.
- **Pace of work:** `maxInstances` on public endpoints; idempotency keys on payment callbacks (mostly ✅ already, through transaction-id de-duplication).
- **Region:** new functions in `europe-west1`, next to Firestore. Existing webhook URLs stay until a planned switch.
- **AI-assisted insights** 🔲: a server-side function that sends only the summary figures it needs, never names, phone numbers or salaries, to a hosted model. The result is cached per day and shown alongside the existing rules-based Kem AI insights. Optional, and it needs a separate decision on provider and cost.
- **Sensor automation** 🔲: if relays (fans, lights, water) are added, use a command queue (`sensorCommands/{id}`, written only by functions, acknowledged by the device) with limits and a manual override. The device should never act on a reading without a server-side check.

---

## 10. Netlify deployment plan

| Step | What | Status |
| --- | --- | --- |
| 1 | Add `netlify.toml`: publish directory, security headers, and cache rules (`sw.js` and `index.html` never cached; `app.js` and `styles.css` short cache; images and videos long cache). | 🔲 |
| 2 | Content-Security-Policy, started in **report-only** mode for a week. It allows gstatic, googleapis, firebaseio, cloudfunctions, run.app, Google Fonts and the Daraja/IntaSend checkout domains, then switches to enforce. | 🔲 |
| 3 | Pick the Firebase project from the address the app is opened on: production domain → `kenokip-farm`; deploy previews, the `staging` branch and `localhost` → `kenokip-farm-staging`. This is a small change in the Firebase config section of `app.js` and `farm.config.js`. | 🔲 |
| 4 | GitHub Actions: on every pull request, run `tests/run-all.js --rules`. Netlify waits for the check before publishing. | 🔲 |
| 5 | Optional: GitHub Actions deploys rules and functions to **staging** automatically, and to **production** only with your manual approval (a protected environment). This replaces running `firebase deploy` from a personal computer. | 🔲 |
| 6 | Shrink the first load: serve the welcome videos at a lower size or load them only when played. 37 MB of video is the bulk of the site. | 🔲 |

---

## 11. Backup and disaster recovery

### 11.1 Today

| Protection | Status |
| --- | --- |
| Weekly compressed backup (Sunday 02:40 Nairobi time), newest 26 kept, optional email copy | 🟡 incomplete (H1) |
| *Back up now* button, download and restore from Settings | ✅ |
| Trash for 30 days, year archives | ✅ |
| `before-money-move` backup | ✅ |
| Firestore point-in-time recovery or managed exports | ❓ probably off |
| A backup copy outside the project | 🔲. Backups sit in the same bucket as user photos, so anyone with project owner access, or a mistake, can delete both. |

**Recovery figures today:**

- **Data loss window (RPO):** up to 7 days for what the backup covers. For the Finance ledger and HR records, a total loss, because they aren't backed up.
- **Time to recover (RTO):** about 1 hour, using the restore button.

### 11.2 Proposed

1. **Fix `makeBackup()`** (H1): every collection, with no silent cap, and the backup reports how many records it copied per collection and any errors. Section 14 lists what to check before a restore depends on it.
2. **Turn on point-in-time recovery** for Firestore. This allows reading the database as it was at any minute in the last 7 days.
3. **Daily managed export** (`gcloud firestore export`, run by a scheduled function) to a separate bucket, ideally in a separate Google Cloud project, with object retention (locked) and a lifecycle rule (keep 30 daily and 12 monthly).
4. **Restore drill each quarter:** restore the latest export into staging and run the test suite against it.
5. **Runbook:** a short section in OPERATIONS.md covering who does what if the project, an account or the data is lost, including M-Pesa key rotation and re-registering C2B URLs.

**Recovery figures after:**

- **Data loss window (RPO):** 1 minute for the last 7 days; 24 hours after that.
- **Time to recover (RTO):** under 2 hours, rehearsed each quarter.

---

## 12. Roadmap

Each item is approved before it starts. It is built and tested on a branch, then deployed to staging once that exists, then to production. Steps that change production data (P2) include a backup and an undo plan.

### P0: this week (small, no data changes)

| # | Task | Finding |
| --- | --- | --- |
| 1 | Check in the console that the webhook and IntaSend secrets are set (you do this; I'll list the exact pages) | H2 |
| 2 | Deploy the 4 December changes if they aren't live: `firebase deploy --only firestore,storage,functions,hosting` | M6 |
| 3 | Make webhook checks refuse callers when the secret is missing, and show a warning on the Team page | H2 |
| 4 | Fix the backup (all collections, error reporting), plus a test that fails if a collection is left out; correct OPERATIONS.md | H1 |
| 5 | Turn on Firestore point-in-time recovery (one console setting, low cost) | H1 |
| 6 | Restrict the web API key to your domains | L4 |

### P1: next 2–4 weeks

| # | Task | Finding |
| --- | --- | --- |
| 7 | Create the staging Firebase project, point previews at it, and add the GitHub Actions test run | H4 |
| 8 | `netlify.toml` with headers (CSP in report-only mode first) | L3 |
| 9 | Server-side audit trigger on the farm document, money, HR and payroll | H3, M3 |
| 10 | Mass-delete guard and admin-only `settings` in the rules (emulator tests first) | H3, M1 |
| 11 | Per-type Storage rules for attachments | M2 |
| 12 | App Check in monitoring mode, then enforced after 2 weeks | H5 |
| 13 | Lock down `voiceCallback` | M4 |
| 14 | Daily managed export to a locked bucket, plus the restore drill | H1 |

### P2: 1–3 months

| # | Task |
| --- | --- |
| 15 | Split functions into codebases; new functions in `europe-west1` |
| 16 | Move `healthRecords` to per-record storage with `sector`, then animal profiles, then daily logs (each a separate, approved move) |
| 17 | Sector claims and sector rules |
| 18 | Dependency upgrades (Firebase web SDK, `firebase-functions`, `firebase-admin`) on staging |
| 19 | Smaller first load (videos, splitting `app.js` by page if worthwhile) |

### P3: optional, after P2

| # | Task |
| --- | --- |
| 20 | Multi-factor sign-in for admin accounts (Identity Platform) |
| 21 | AI-assisted insights through a server-side function with minimal data |
| 22 | Sensor automation with a command queue and overrides |
| 23 | Read-only auditor role |

---

## 13. Costs and scaling

These are **estimates** from the code and public Google and Netlify price lists for a farm of this size (about 10 users, one farm). Check them against Google Cloud → Billing → Reports ❓ before relying on them.

| Service | What drives the cost | Estimate now | Watch for |
| --- | --- | --- | --- |
| Firestore | Reads (each save means one read per open device, plus listeners), writes, storage under 1 GB | Within the free daily allowance (50k reads, 20k writes) | Many devices open all day while others save often. After the moves in section 6.2, reads per save shrink to one small record. |
| Cloud Functions / Cloud Run | About 140 functions, scale to zero, calls in the low thousands per month | Within the free allowance (2M calls) | `sensorWatchdog` runs every 10 minutes (about 4,300 runs a month), still free. Cold starts, not cost. |
| Cloud Scheduler | 8 scheduled jobs (3 free) | About US$0.50 a month | |
| Artifact Registry | One container image per function (about 140) | Can quietly reach a few US$ a month | Set a clean-up policy: `firebase functions:artifacts:setpolicy` |
| Cloud Storage | Photos, CVs, 26 backups | Under US$1 a month | Video and photo uploads |
| Secret Manager | About 30 secrets | About US$2 a month (6 active versions free, then US$0.06 each) | Old versions; destroy the ones you've replaced |
| Point-in-time recovery + daily exports | Storage of 7 days of changes and exports | Under US$1 a month at this size | |
| Netlify | Bandwidth (100 GB a month on the free plan), build minutes (none, no build step) | Free | 37 MB of video and a 1.5 MB `app.js` re-downloaded after each update |
| App Check (reCAPTCHA Enterprise) | Assessments (10k a month free) | Free at this size | |
| Identity Platform MFA (optional) | Monthly active users; SMS costs extra | Check current pricing before deciding | |
| M-Pesa, IntaSend, Africa's Talking, Gmail | Per transaction or message, billed by each provider | Outside Firebase | |

**Likely total today:** a few US dollars a month, plus provider transaction fees.

**Scaling concerns, in order:**

1. **The 1 MiB limit on the farm document.** It is a hard stop: saves fail once it's full. Archiving helps, and the moves in section 6.2 remove the limit.
2. **Whole-document downloads to every phone** on each save. This costs mobile data, not Firebase money.
3. **Deploy rate limits** with about 140 functions (section 3.7).
4. **Region round-trips** (Europe ↔ USA) on every function call.
5. **Running another farm:** the "template" model (one Firebase project per farm, see `farm.config.js`) scales well and keeps each farm's data apart. A shared multi-farm setup isn't recommended unless that becomes the business plan.

---

## 14. What could not be checked from here

The following need someone signed in to the Firebase, Google Cloud or Netlify consoles. I can give exact click-by-click steps for each.

1. Which function secrets are set, especially `MPESA_WEBHOOK_SECRET` and `INTASEND_WEBHOOK_SECRET` (H2).
2. Whether the 4 December rules, functions and Hosting rewrites are deployed (M6).
3. Authentication: enabled sign-in providers, password policy, and that sign-up is disabled.
4. Web API key restrictions (L4).
5. Firestore point-in-time recovery, and any composite indexes made in the console.
6. Storage bucket location, and any lifecycle or retention settings.
7. Netlify: build settings, environment variables, deploy-preview access, custom domain and HTTPS.
8. Actual monthly costs (Billing → Reports).
9. Whether the sample data in `index.html` can ever reach the cloud. The code suggests it is only used before sign-in; I'll confirm this with a test before relying on it.
10. That `restoreFarmData` handles the extra collections a fuller backup would contain (needed before item 4 in P0 is relied on).

---

*Next step: tell me which roadmap items to start. P0 items 3–6 can be built and tested on a branch right away. Nothing goes to production without your go-ahead.*
