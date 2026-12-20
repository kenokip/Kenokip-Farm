# Cloud Functions regions (L6): assessment and migration plan

December 2026. Status: **the code assessment and the live layout check
are complete; latency run 1 of 3 from Kenya is in (section 3).
No function has been moved.** Nothing in production has changed.

Live check (owner action 1, 20 December 2026) on both projects:
- production: 159 functions, all 2nd gen, all in us-central1, Firestore in **eur3**;
- staging: the same 159 functions, Firestore in **nam5** (USA).

Staging's database is therefore in a different place from production's.
The measurements use an empty eur3 database created on staging for the
purpose (section 10).

What was added in this step:

| File | What it is |
| --- | --- |
| `tools/region-audit.js` | Read-only. Lists every deployed function with its generation, region, trigger, runtime, memory, CPU, concurrency, timeout, instances, retry and secrets. Reads the Firestore location and flags any function in a different region from the database. Also compares the deployed settings with the code. |
| `tools/region-probe/` | A small **staging-only** HTTP function, deployed as one copy per candidate region. Each copy times Firestore reads from where it runs. It has its own `firebase.json` and codebase, so the app's deploys never deploy or delete it. It refuses to run on production and writes nothing. |
| `tools/region-latency.js` | Run on a computer in Kenya. For each candidate region it measures the cold start, the round trip from here, and the Firestore read time measured inside the function. |
| `functions/once.js` + changes | A "do it once" guard for background work, described in section 5. |
| `tests/unit/region.test.js` | 28 checks, including guard rails that fail if a function is moved before the things that call it are ready. |
| [FUNCTION-INVENTORY.md](FUNCTION-INVENTORY.md) | All 159 functions as the code declares them. |

---

## 1. Existing deployment inventory

From the code (`node tools/region-audit.js`). The full table is in
[FUNCTION-INVENTORY.md](FUNCTION-INVENTORY.md).

| | Count | Region | Notes |
| --- | --- | --- | --- |
| All functions | **159** | **us-central1** (Iowa, USA) | All **2nd gen**, Node.js 22 |
| Callable (`onCall`, used by the app) | 125 | us-central1 | The app calls `firebase.functions()`, which means us-central1 |
| HTTP (`onRequest`) | 15 | us-central1 | 13 payment webhooks set no region, so they get the default (us-central1). The other 2 are `voiceCallback` and `sensorIngest` |
| Scheduled | 10 | us-central1 | Times set in Africa/Nairobi |
| Firestore triggers | 9 | us-central1 | 5 audit-log triggers, 2 HR notifications, account-event emails, public farm page |
| Storage triggers | 0 | — | |

Settings:

| Setting | Functions | Notes |
| --- | --- | --- |
| 256 MB, 60 s timeout | 148 | The platform defaults |
| Larger memory or longer timeout | 11 | For example `backupNow` (1 GB, 300 s), `weeklyBackup` (1 GB, 540 s, 2 retries) and `restoreBackup` (2 GB, 1800 s). The CV, backup and archive callables have 512 MB |
| Minimum instances | **0 everywhere** | No always-on cost |
| Maximum instances | 1 set | `sensorIngest`: 3. All others use the platform default |
| Retries | 2 | Only `weeklyBackup` and `dailyExport` (2 each). The Firestore triggers have retries **off** |

External services the functions call:
- Safaricom Daraja (M-Pesa: STK, B2C, B2B, C2B, balance, transaction status, QR)
- IntaSend
- Africa's Talking (SMS, WhatsApp, voice)
- Gmail SMTP and SendGrid (email)
- Firebase Cloud Messaging (push)
- An IP-to-location lookup (`geo.js`)

**Checked against the live projects (owner action 1):** both projects
match the code.
- 159 functions, all 2nd gen, all in us-central1.
- Every function runs with **1 CPU and concurrency 80**: one instance can serve up to 80 requests at once.
- Minimum instances 0 everywhere.
- Memory and timeouts as in the code.

Still to collect: how often each function is called (Firebase console →
Functions → each function → Usage, last 30 days).

## 2. Current Firestore and Storage locations

| Resource | Location | Source |
| --- | --- | --- |
| Firestore `(default)`, production | **`eur3` (Europe multi-region)**, confirmed | `tools/region-audit.js --project kenokip-farm`, 20 December 2026. All 159 functions, including the 9 Firestore triggers, are flagged as being in a different region from the database. |
| Firestore `(default)`, staging | **`nam5` (USA multi-region)**, confirmed | Different from production. Staging's own database can't stand in for production's in latency tests. The probe uses a separate, empty `probe-eur3` database on staging. A database's location can't be changed after it is created. |
| Cloud Storage default bucket | **Not known yet** | Not readable by the tool. Find it in Firebase console → Storage → Files, next to the bucket name. A project whose database is in eur3 is normally given an `EU` bucket. |
| Cloud Functions | us-central1 | Code; deployed list in action 1 |
| Cloud Scheduler jobs | us-central1 | Created next to each scheduled function |
| Secret Manager | Global (replicated automatically) | Not tied to one region; moving functions doesn't move or change secrets |

**What this means:** with the database in eur3, every function call
crosses the Atlantic between Iowa and Europe, once per Firestore read or
write. Most callables do several sequential reads (the caller's role,
security state, then the data), so the delay adds up. The triggers and
scheduled jobs are almost nothing but Firestore work. Each cross-region
read or write also counts as network egress between regions, which
Google bills.

## 3. Region comparison

Candidates: **europe-west1** (Belgium, next to eur3), **africa-south1**
(Johannesburg) and **us-central1** (where everything runs now).

| | us-central1 (now) | europe-west1 | africa-south1 |
| --- | --- | --- | --- |
| 2nd gen functions | Yes | Yes | Yes, 2nd gen only ([Firebase locations](https://firebase.google.com/docs/functions/locations)) |
| Pricing tier | Tier 1 | Tier 1 | Tier 1 per the same page; confirm on the pricing page before deciding |
| Distance to users in Kenya | Far (Kenya ↔ central USA) | Medium (Kenya ↔ Belgium; most East African traffic leaves the continent through Europe) | Nearest by geography. Not guaranteed by network route: some Kenyan networks reach South Africa through Europe |
| Distance to Firestore (eur3) | Far: every read crosses the Atlantic | **Next to it** | Far: every read goes Johannesburg ↔ Europe |
| Distance to Storage (bucket location to be confirmed) | Far if the bucket is EU | Next to it if the bucket is EU | Far if the bucket is EU |
| Firestore triggers | Works, with the location warning | **Recommended by Firebase for eur3**: the trigger has to be in the database's location | Not next to the database |
| Cloud Scheduler | Yes | Yes | **Not shown on the Cloud Scheduler locations page.** Must be tested before any scheduled function goes there ([Scheduler locations](https://docs.cloud.google.com/scheduler/docs/locations)) |
| Payment webhooks | URLs already registered with Safaricom and IntaSend | New URLs, re-registration needed | New URLs, re-registration needed |
| Data location / compliance | Data leaves Europe while it is processed | Data stays in the EU | Data is processed in South Africa |

Notes:
- **Distance to users:** measure with `tools/region-latency.js`; the rows above are geography, not measurements.
- **Compliance:** Kenya's Data Protection Act 2019 allows transfers abroad with appropriate safeguards. None of the three regions is in Kenya, so this doesn't favour one of them.

### Measured from Kenya (staging, `probe-eur3` database)

| Run | Time (UTC) | Region | Cold call | Round trip median (min) | Firestore read in function | Est. callable (round trip + 3 reads) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 2026-12-20 14:18 | us-central1 | 2937 ms | 820 ms (725) | 145 ms | 1255 ms |
| 1 | 2026-12-20 14:18 | **europe-west1** | 1664 ms | **291 ms (256)** | **19 ms** | **348 ms** |
| 1 | 2026-12-20 14:18 | africa-south1 | 3883 ms | 914 ms (879) | 189 ms | 1481 ms |
| 2 | | | | | | |
| 3 | | | | | | |

15 warm requests per region, from the owner's computer in Kenya. What run 1 shows:
- **europe-west1 is faster on both parts:** about 0.5 s shorter round trip from Kenya, and Firestore reads about 7× faster than from us-central1.
- **africa-south1 is the slowest from this connection.** Its round trip (914 ms) is longer than Europe's, which fits Kenyan traffic reaching South Africa through Europe. Its Firestore reads (189 ms) are the slowest because they go back to Europe.
- **Cold calls** here are for the tiny probe, not the app. They show the network and platform part only; the app's own loading time (section 5) comes on top.
- One run from one connection. Runs 2 and 3 check that the pattern holds at other times of day; mobile networks may differ.

How the choice works out per call. A call from a phone in Kenya takes
about

> time from Kenya to the function region **+** (number of sequential
> Firestore reads and writes) × (time between the function region and
> the database)

- **Johannesburg** shortens the first part.
- **Europe** makes the second part almost nothing.

Johannesburg wins only for calls that hardly touch Firestore, and nearly
every callable here reads at least the caller's user and security records.
So **europe-west1 is expected to win for almost everything**. This is an
expectation, not a measurement. Owner action 2 measures both parts from
Kenya, and the decision should follow the numbers.

**Johannesburg in future:** it becomes the better choice only if the
database itself is in Johannesburg. Moving the database is outside this
task and would be a separate project (a new database, export and import,
downtime). If the farm later serves users outside Africa, europe-west1 is
still a central choice.

## 4. Recommended regions (provisional until the measurements are in)

| Category | Functions | Recommendation | Why |
| --- | --- | --- | --- |
| Firestore triggers | 9 | **europe-west1** | Firebase recommends the region next to the database; the trigger has to be in the database's location. Users don't wait on them. |
| Scheduled jobs | 10 | **europe-west1** | Nobody waits on them; nearly all their work is Firestore and Storage. |
| Callables used by the app | 125 | **europe-west1**, if the measurements confirm it | Shortest total time when calls read Firestore several times (section 3). |
| Payment webhooks (M-Pesa STK, B2C, B2B, C2B, balance, status; IntaSend) | 13 | **Stay in us-central1 for now** | Their addresses are registered with Safaricom and IntaSend, and production C2B URL changes go through Safaricom. They run rarely and no user waits on them, so moving them saves little and risks lost payments. Revisit separately. |
| `voiceCallback` (Africa's Talking) | 1 | Stay in us-central1 | The URL is configured at Africa's Talking. |
| `sensorIngest` | 1 | Stay in us-central1 | Its URL is built into the sensor boxes' setup (`app.js` shows it to the installer). Moving it means re-pairing every box. |

`africa-south1` is not recommended for any category while the database
is in eur3.

## 5. Performance findings

Measured in this environment (not in Google Cloud):

- **Code loading on every cold start: about 200–270 ms** on a full CPU (3 runs).
  - All 159 functions share one `index.js`, so each one loads every module.
  - The largest pieces are the Firebase SDKs (about 80 ms), `@simplewebauthn/server` (about 70 ms, which only the fingerprint functions need), `firebase-admin` (about 35 ms) and `nodemailer` (about 25 ms).
  - On Google's default fractional CPU for 256 MB functions, expect this to take several times longer.

Observations from the code, which need the live numbers from actions 1 and 2:

| Topic | Finding | Recommendation |
| --- | --- | --- |
| Cold starts | Minimum instances are 0, so the first call after idle starts an instance. | Keep 0 (it is the cheapest). Measure the cold start in action 2 before considering `minInstances: 1` on the 2–3 calls users wait on most. That would cost roughly an always-on small instance each, every month. |
| Dependency loading | Fingerprint and email libraries load in every function. | Load `@simplewebauthn/server` lazily inside the fingerprint functions, and `nodemailer` is already lazy. This is a small, low-risk change; do it after measuring and measure again afterwards. |
| CPU and concurrency | Deployed with **1 CPU and concurrency 80** (live check). The code loads quickly on a full CPU, and one instance can serve up to 80 requests at once, so bursts rarely need extra cold starts. | No change. More CPU wouldn't help cold starts much, and less would slow them down. |
| Memory | 148 functions at 256 MB, with heavier jobs raised. | No change without a memory-exceeded error in the logs. |
| Timeouts | Defaults of 60 s for small calls. The backup, restore and archive functions are raised as needed. | No change. |
| Max instances | Only `sensorIngest` is capped (3). | Consider caps (for example 10) on public, unauthenticated endpoints as a cost guard. Not a region matter. |
| Retries | Triggers don't retry. Backups and exports retry twice. | Keep. Now that the triggers are guarded (below), retries could be turned on for them later. |
| Network calls | Every Firestore call from us-central1 crosses to Europe (if eur3 is confirmed). | The region move is the fix. |

**Duplicate protection, added in this step (`functions/once.js`).**
Background functions can run twice for the same thing. This already
happens occasionally today, because Google can deliver an event more than
once. During a region move, the old and new copies can both run.

| Before | Now |
| --- | --- |
| The 5 audit triggers wrote a second audit entry | One entry, keyed by the event's own id |
| Leave and duty triggers sent a second notification | One notification, keyed by the event's own id |
| Account security emails went out twice | One email, keyed by the event's own id |
| The 5 emailing schedules (daily summary, weekly summary, weekly digest, birthday reminder, backup health check) sent a second email if both copies fired | One email, keyed by the job and its planned run time, which is the same for both copies |

- **Backups and exports are deliberately not guarded.** They retry on failure, and a claimed-then-failed run would block the retry. A second backup is harmless.
- **If Firestore can't record the claim, the work runs anyway.** A rare duplicate is better than a lost alert.
- **Claims are kept a week,** then removed by the nightly `pruneNotifications` job. They are left out of backups.
- **Tests:** 9 unit checks, plus 2 checks in the Firestore emulator, where the same event run twice gives one notification.
- **Not yet proven:** that an old and a new trigger copy receive the **same** event id from Google. Staging test 10 checks this. Until then, the protection during a trigger move rests on the plan in section 6.

**Payments already handle duplicates.**
- C2B confirmations: ids `c2b_<TransID>`, written with `addTransactionIfNew`.
- IntaSend and STK callbacks: matched to the pending payment, recorded in a transaction, payment id checked before adding.
- B2C results: keyed by the conversation id.

Moving callables cannot cause duplicate charges: each call goes to exactly
one region. Webhooks are not being moved.

## 6. Migration plan

Nothing here starts without the owner's approval of each stage. Every
stage is first done on staging. The old copy is never deleted until the
new one is verified.

**Stage 0. Facts (owner, about 30 minutes).** Do owner actions 1–3. If
production Firestore turns out **not** to be eur3, stop: this plan
changes. If the measurements don't show europe-west1 faster, stop and
keep us-central1.

**Stage 1. Scheduled jobs (10).**
1. In the code, set `region: 'europe-west1'` on these 10. Deploy to staging.
2. Firebase offers to delete the us-central1 copies. **Answer No.**
3. In Google Cloud console → Cloud Scheduler, **pause** each old `firebase-schedule-…-us-central1` job. Pausing can be undone; deleting can't.
4. Trigger each new job with "Force run" and check its log and result (the email arrived, the export file exists, the backup is listed).
5. After a week of correct runs, delete the old functions: `firebase functions:delete NAME --region us-central1`.
6. Production: the same steps. Deploy outside the job times (02:40–08:00 and 19:30 Nairobi) so nothing is due during the switch.

**Stage 2. Firestore triggers (9).**
1. Same as Stage 1, but the old copies can't be paused.
2. Deploy the new copies, check them (staging test 10), then delete the old ones the same day.
3. While both run, the duplicate guard keeps one audit entry, one notification and one email per event, provided staging test 10 passes.
4. If test 10 fails, delete the old copy in the same session, right after the new one is confirmed. The overlap is then minutes, and an audit entry duplicated in that window is the worst case.

**Stage 3. Callables (125). Only if action 2 shows europe-west1 faster.**
1. Deploy each callable to **both** regions at once (`region: ['us-central1', 'europe-west1']`).
2. Point the app at the new region. `app.js` calls `firebase.functions()` in 88 places, and `order.html` and `order-admin.html` once each. Replace them with one helper that returns `firebase.app().functions('europe-west1')`, so there is a single place to switch back. Update the unit test's expected region.
3. Release the app. Phones on the old version keep calling us-central1; new versions call europe-west1. Payment-starting callables (`initiateDeposit`, `paySalaryViaMpesa`, `initiateBankPayout` and others) behave the same in either region and keep their duplicate checks.
4. After 4 weeks, check us-central1 usage in the console. Once it is near zero, remove `'us-central1'` from the code and deploy. Firebase offers to delete the old copies; answer Yes.

**Stage 4. Webhooks: not planned.** If ever wanted:
1. Deploy copies in the new region.
2. Change `MPESA_CALLBACK_BASE_URL` and the Hosting rewrites.
3. Re-register the C2B URLs with Safaricom; production needs Safaricom.
4. Update IntaSend and Africa's Talking.
5. Keep both copies until each provider has delivered to the new URL.

**Rollback at every stage.** The old copy still exists until the final
deletion step.
- Schedules: resume the old Scheduler job and pause the new one.
- Triggers: deploy the previous commit.
- Callables: the app setting goes back to `firebase.functions()` and the old copies are still live.

No data moves at any stage, so there is nothing to restore.

The guard rails in `tests/unit/region.test.js` fail the build in four cases:
- a callable is moved without the app,
- a webhook is moved,
- a Hosting rewrite points at the wrong region,
- the sensor URL doesn't match.

## 7. Staging test results

**Not run yet.** The staging project needs the owner's sign-in. Results go
in this section when available.

| # | Test | How | Result |
| --- | --- | --- | --- |
| 1 | Function runs in the proposed region | Stage 1 on staging; check the region in the console | pending |
| 2 | Firestore triggers | Edit a farm record; one `auditLog` entry; leave request gives notifications | pending |
| 3 | Storage triggers | None exist | n/a |
| 4 | HTTP endpoints | `regionProbe` in each region (action 2) | **passed:** deployed and answered in all three regions, including africa-south1 (20 Dec) |
| 5 | Callables | Sign in to staging after Stage 3; use the Directory, Finance and payslips | pending |
| 6 | Webhook processing | Not moved. Sandbox STK push still lands (`mpesaStkCallback`) | pending |
| 7 | Payment requests | Sandbox STK push and B2C from staging after Stage 3 | pending |
| 8 | Backups | "Force run" weeklyBackup and dailyExport in the new region; *Back up now*; restore drill | pending |
| 9 | Audit logging | Same as test 2 | pending |
| 10 | Duplicate events | Both trigger copies deployed: one audit entry and one notification per change; two `eventClaims` attempts in the logs ("skipped: already handled") | pending. Code verified in unit tests and the emulator |
| 11 | Retry behaviour | Force a failing weeklyBackup (staging): it retries twice and the alert email arrives | pending |
| 12 | Performance and latency | `tools/region-latency.js` (action 2), run at 3 different times of day | run 1 of 3 done (section 3) |

Automated tests in this repository: **all pass**. That covers every
check, including 330 emulator checks, 28 region checks and 2 new emulator
checks for duplicate events.

## 8. Deployment status

- **No function has moved region, and nothing has been deployed to production by this step.**
- The code changes are the duplicate guard and the tools. They change no region and no endpoint.
- They go live with the next normal functions deploy. It is safe to deploy them on their own, before any migration: they only stop duplicates.

## 9. Cost implications

- **Moving regions:** us-central1, europe-west1 and africa-south1 are all listed as Tier 1, so compute prices should be the same. Confirm on the pricing page.
- **Cross-region traffic (lower after a move):** if the database is eur3, every Firestore read from us-central1 is billed network egress between regions. Moving triggers, schedules and callables next to the database removes most of it. At this farm's volume it is likely small; the Cloud Billing report (filter "Network") shows the real figure.
- **During a migration (higher for a while):** two copies of each moved callable exist for about 4 weeks. Idle copies cost almost nothing with minimum instances at 0, but each has a small container image stored in Artifact Registry.
- **Region probe:** fractions of a cent on staging. Delete it after measuring.
- **Duplicate guard:** one small document write per trigger event and per scheduled email run, and a nightly clean-up. A few hundred writes a day at most; within the free daily quota on most days.
- **What would add cost:** minimum instances above 0, or `cpu: 1` on many functions. Neither is recommended without the measurements.

## 10. Remaining risks and owner actions

**Owner actions**

1. **Done:** live layout read on both projects with `node tools/region-audit.js` (20 December 2026). Still to note: the Storage bucket location (Firebase console → Storage).

2. **Measure from Kenya** (staging only; database and probe created 20 Dec, run 1 done). First create an empty eur3 database on staging to stand in for production's:
   ```
   firebase firestore:databases:create probe-eur3 --location eur3 --project kenokip-farm-staging-5c97d
   firebase deploy --config tools/region-probe/firebase.json --only functions --project kenokip-farm-staging-5c97d
   node tools/region-latency.js --project kenokip-farm-staging-5c97d
   ```
   - Run the third command three times: morning, afternoon and evening. Send the outputs.
   - If africa-south1 fails to deploy, note the error; that is a finding too.
   - Afterwards delete the database with `firebase firestore:databases:delete probe-eur3 --project kenokip-farm-staging-5c97d`.
   - Remove the probe with `firebase functions:delete regionProbe --region us-central1 --project kenokip-farm-staging-5c97d`, then the same for `europe-west1` and `africa-south1`.

3. **Call volumes:** Firebase console → Functions → Usage. Note the 10 most-called functions over 30 days.

4. **Approve or reject** each migration stage after seeing the numbers.

**Risks**

- **Staging's database is in nam5, production's in eur3.** The latency measurements avoid this by using the `probe-eur3` database. Functional tests on staging (sections 6 and 7) still run against a US database, so they check behaviour, not speed.
- **Cloud Scheduler in africa-south1 is unconfirmed.** This doesn't matter unless Johannesburg is chosen.
- **Same event id across two trigger copies is unconfirmed** (staging test 10). The plan has a fallback (short overlap).
- **Old app versions** keep calling us-central1 after Stage 3. This is the reason for the 4-week dual deployment.
- **The webhooks stay in us-central1,** so payment callbacks still cross to the database in Europe. This is accepted for now; changing them needs Safaricom.
- **New functions:** the earlier plan said new functions should go to europe-west1. The employee directory functions were created in us-central1 to match how the app calls them. Keeping everything in one region until Stage 3 is the simpler, safer choice. The region test enforces it for callables.
