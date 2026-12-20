# Plan for the remaining findings (Phase 2B, Task 6)

Written 19 December 2026. This is a plan only. Nothing here has been started,
and each item needs the owner's approval before work begins. Items that change
live data have a backup, a dry run on the test copy, and an undo step.

Order of work, each one finished and checked before the next:

| # | Item | Finding | Risk if left | Size | Changes live data? |
| --- | --- | --- | --- | --- | --- |
| 1 | Dependency upgrades (backend) | L5 | Known security advisories in libraries | 1–2 days | No |
| 2 | Team contact privacy | L1 | Every team member can read everyone's email and phone | 2–3 days | Yes: copy, then remove fields |
| 3 | CSP enforcement | L3 | A script injected into a page could send data elsewhere | ½ day + 2 weeks watching | No |
| 4 | Per-record collections: health records first | H3 (full fix), size limit | One staff account can rewrite a whole list; the farm record grows towards 1 MiB | 1 week per list | Yes: a data move |
| 5 | Functions region | L6 | Slower calls (USA ↔ Europe database); data crosses regions | 1 week, spread over a month | No, but webhook addresses change |

---

## 1. Dependency upgrades (L5)

`npm audit` on `functions/` today: 2 critical, 4 high, 11 moderate, 1 low.
Most are inside libraries that Firebase's own packages pull in
(`proxy-addr`, `websocket-driver`, `body-parser`, `node-forge`, `@grpc/grpc-js`).

| Package | Now | Latest | Notes |
| --- | --- | --- | --- |
| firebase-functions | 6.6.0 | 7.x | Major: check `onCall` options and the scheduler API. The MFA and App Check gate (`functions/mfaGate.js`) wraps `onCall` and must be re-tested. |
| firebase-admin | 12.7.0 | 14.x | Major: Node 22 already. Fixes most transitive advisories. |
| @google-cloud/firestore | 7.11.6 | 9.x | Used for the daily export client. |
| nodemailer | 6.10.1 | 7+ | High advisory; API mostly unchanged. |
| @simplewebauthn/server | 13.2.2 | 14.x | Fingerprint unlock; re-test with a real phone. |
| node-fetch, dotenv | 2.x, 16.x | 3.x, 17+ | node-fetch 3 is ESM-only; replace with Node's built-in `fetch` instead. |
| Web app: Firebase JS SDK | 10.14.1 (compat) | 11–12 | Keep compat for now. A move to the modular SDK is a rewrite of the Firebase calls in `app.js` and is **not** recommended. 10.x still gets fixes. |

Steps: one package at a time on a branch → full test suite → deploy to the
test project → try payments in sandbox, sign-in, backups → deploy live.
Undo: redeploy the previous commit (`firebase deploy --only functions` from it).

## 2. Team contact privacy (L1)

Today `users/{uid}` (readable by every team member, for messaging and the
directory) holds name, role, job, photo **and** email and phone.

Plan:

1. Add `contacts/{uid}` with `email`, `phone`. Rules: the person, the owner
   and co-admins can read; everyone else can't. (HR already uses a similar
   pattern for `privateProfiles`.)
2. Change the app to read phone/email from `contacts` where it needs them
   (calls, WhatsApp links, the directory for admins). Staff see names and
   roles only, and use in-app messages.
3. A backend function copies existing email/phone into `contacts` (safety
   backup first; dry run on the test copy; the count is checked).
4. Only after the new app version has been live for two weeks: remove the
   fields from `users` (second approval).

Undo: until step 4, nothing is lost; the old fields are still there.

Open question for the owner: should farmhands be able to call each other from
the app? If yes, keep phone visible between staff, and hide only email.

## 3. Content Security Policy (L3)

`netlify.toml` already sends `Content-Security-Policy-Report-Only`.

1. On the test copy, use every page for a day (including payments, maps,
   photos, push alerts, order pages) with the browser console open; list any
   *Refused to load* warnings and add the missing hosts.
2. Same on the real site for two weeks.
3. Rename the header to `Content-Security-Policy`. Undo: rename it back
   (one Netlify deploy).

Later: `script-src 'unsafe-inline'` is still needed because `index.html` has
inline scripts. Moving them into files would allow removing it.

## 4. Per-record collections (H3 full fix)

Lists in `farms/kenokip` today: flock, livestock (animal register), health
records, egg/milk/feed logs, inventory, customers and others. Money, HR,
payroll, messages and sensors already moved out.

Order: `healthRecords` → animal profiles → daily logs. For each list:

1. New collection (`healthRecords/{id}`), rules per record: staff can create,
   and edit or delete only their own records for a short time; admins can do
   anything. The server change log covers it.
2. App reads from and writes to the new collection, falling back to the old
   list while both exist (this is how the money move was done).
3. One-time move function: safety backup → copy every record → count and
   compare → mark the list as moved. Dry run on the test copy first, with the
   restore drill.
4. After two weeks, remove the old list from the farm record (second approval).

Backup and *Restore everything* already handle any collection, so moved lists
are covered automatically.

## 5. Functions region (L6)

> Superseded by [REGION-REPORT.md](REGION-REPORT.md) (assessment, measurements to run, staged plan).

Database: `eur3` (Europe). Functions: `us-central1` (USA), 151 functions.

- New functions go to `europe-west1` from now on.
- Callables used by the app: deploy each to `europe-west1` as well, switch the
  app to call the new region, keep the old one for a month (phones on an old
  version), then delete the old one.
- Webhooks (M-Pesa C2B/STK/B2C, IntaSend, Africa's Talking, sensors): the URL
  changes. Register the new URL with each provider, keep both running for a
  week, then delete the old. The C2B URL registration is with Safaricom and
  may need their approval for production; plan around that.
- Scheduled jobs: move any time; they have no address.

Undo: the old-region copy stays until the end of each step.

---

## Also still open (not in Task 6)

- **Staging project and drills** (owner): create the test project and run the
  two restore drills in [RECOVERY.md](RECOVERY.md).
- **App Check enforcement**: after monitoring ([APP-CHECK-AND-API-KEY.md](APP-CHECK-AND-API-KEY.md)).
- **MFA rollout**: [MFA.md](MFA.md), step by step.
- **Off-project copy of exports**: a second bucket in a separate Google Cloud
  project, so losing the whole project doesn't lose the backups.
