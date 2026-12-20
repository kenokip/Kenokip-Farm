# Backup and disaster recovery: audit and implementation report

**Date:** 20 December 2026
**Branch:** `claude/poultry-repo-review-4mngt6` (pull request #6; #5 merged earlier with Phase 2B only)
**Status in one line:** backups and full restore are built, hardened and
tested on the emulators, and **a full backup and a full restoration have
been demonstrated on the real staging project** `kenokip-farm-staging-5c97d`
(20 Dec 2026, 05:24 UTC): every backed-up record deleted, then restored and
checked, **PASSED** (report: `docs/drills/`). **Deployed to production on
20 Dec 2026** and confirmed in the live app (section 4). Still open: the
console protections (PITR, daily export, soft delete, Owner review).

---

## Phase 1: audit of what existed (before this work)

Code read: `functions/farmsettings.js` (backups, export, health check),
`functions/restore.js` (restore, added in Phase 2B, not deployed),
`storage.rules`, `firestore.rules`, `functions/audit.js`, the app's backup
screens.

### What is backed up

The app backup reads **every top-level collection** found in the database at
the time (`db.listCollections()`), so new features are included automatically,
except those listed below on purpose. Today that is:

`farms/kenokip` (the farm record) · `finance` · `meta` (settings) · `incomes` ·
`expenses` · `staffProfiles` · `attendance` · `leaveRequests` · `duties` ·
`performanceReviews` · `payrollEmployees` (+ `salaryHistory` sub-records) ·
`payslips` · `users` · `auditLog` · `accessLogs` · `messages` · `notifications`
· `announcements` · `jobs` · `applications` · `contactMessages` · `receiptLog`
· `pendingSignoffs` · `securityEvents` · `emailLog` · `mpesaQueries` · `c2bLog`
· `b2bPayments` · `bankPaybillSeen` · `cardPayments` · `installOrders` ·
`pendingOrderPayments` · `sensorAlerts` · `sensorSettings` · `archives`, and any
collection added later.

### Deliberately excluded (and why)

| Collection | Reason |
| --- | --- |
| `security` | password/PIN hashes, authenticator secrets: never in a file that may be emailed |
| `privateProfiles` | dates of birth, behind the Birthday PIN |
| `sensorDevices` | sensor box key hashes |
| `sensorLatest`, `sensorDays` | live/raw sensor readings: large and refilled by the boxes |
| `rateLimits`, `appUpdateFor` | temporary counters and signals |
| `farmsPublic` | rebuilt automatically from the farm record |

These **are** in the daily managed export and PITR. Their recovery and
retention policy is now written down (RECOVERY.md §3.4).

### Scheduling and retention (before)

- Weekly app backup, Sunday 02:40 Nairobi; *Back up now*; safety backups
  before money moves, archiving and restores.
- Daily managed export at 03:15 and an 08:00 health check (Phase 2B, not deployed, export off).
- Retention: newest 26 files, fixed.

### Gaps found

| # | Gap | Severity |
| --- | --- | --- |
| 1 | **Pruning ran after every backup, even a failed or unverified one**, so a run of bad backups could delete the good ones. | High |
| 2 | **A failed weekly backup was not reported for up to 8 days** (only an audit line; the email came when "no backup in 8 days" tripped). A backup cut off by the time limit left no trace at all. | High |
| 3 | No retry of failed scheduled backups or exports. | Medium |
| 4 | **No integrity check of the file before restoring**: a changed or damaged file in storage would be restored as is. Counts in the file were not compared. | High |
| 5 | Restore reported one overall number; **no per-collection success/failure**, and one bad record failed the whole batch silently. | High |
| 6 | **Two restores could run at once**; a restore cut off by the time limit stayed "in progress" with no alert. | Medium |
| 7 | Restore needed only the typed word RESTORE: no authenticator code. | Medium |
| 8 | **An old backup could silently change the live 2-step sign-in level** (meta/securitySettings). | Medium |
| 9 | Nothing stopped a backup from one project being restored into another (e.g. real data onto staging). | Medium |
| 10 | The app waited only 70 seconds for the restore answer; a large restore would look like a failure while still running. | Medium |
| 11 | Retention not configurable; backup functions had 512 MiB memory and a 5-minute limit. | Low |
| 12 | Sub-collections are not discovered automatically: only `salaryHistory` is listed. Correct today, but a future sub-collection would be silently missed. | Low (guarded now by a test) |
| 13 | Any document in `farms` other than `kenokip` would be silently skipped. | Low |
| 14 | No written policy for excluded data; no procedure for a compromised administrator; deletion protection of backup files not set. | Medium |

Permissions were fine: backup and restore functions are owner-only; Storage
rules give browsers no access to `backups/`; settings writes are server-only.

### Are the deployed functions the same as the repository?

**Not verifiable from here** (no access to the Firebase project). From the
record of this work: PR #3 and PR #4 were deployed by you; **PR #5 (Phase 2B)
was merged on 20 Dec 2026** (so Netlify publishes its app changes), but its
functions and rules are not known to be deployed, and this work (PR #6) is
not merged or deployed. Until the functions are deployed, the live farm runs
the farm-record-only restore, with no daily export and no health check. A new tool
checks this for you: `node tools/check-deployed.js --project kenokip-farm`
(RECOVERY.md §8).

---

## 1. What was already working

- Weekly, manual and safety app backups of every collection except the
  deliberate exclusions, paged in 500s, with errors recorded, read back and
  verified after saving (Phase 2B code).
- Owner-only backup functions; no browser access to backup files.
- Phase 2B (not deployed): full restore with preview and safety backup,
  daily managed export, morning health check.

## 2. What was missing

Gaps 1–14 above.

## 3. What was implemented

**Backups** (`functions/farmsettings.js`)

- SHA-256 **fingerprint** of every backup file, stored on the file and in a new
  server-only `backupIndex` list; checked after saving.
- **Safe, configurable retention**: the owner sets how many to keep (8–200,
  default 26) in Settings; pruning only after a complete, verified backup; the
  newest 3 verified backups are always kept; the backup list is cleaned with them.
- **Failure reporting**: every attempt is recorded before it starts; a failure
  is recorded with its reason, **emailed to administrators at once**, logged,
  and the scheduler **retries up to twice**; the morning check flags failures
  and cut-off backups; a failed email copy no longer hides a successful backup.
- 1 GiB memory and 9-minute limit for the weekly backup.
- Other `farms` documents included; a test fails if any sub-collection used in
  the code or rules isn't backed up.

**Restore** (`functions/restore.js`, app screens)

- **Integrity check before restoring**: fingerprint, unpacking, farm record,
  per-collection counts. Changed, damaged or short files are refused; older
  files without a fingerprint need an explicit acknowledgement.
- **Same-project check**: a backup from another Firebase project is refused.
- Preview shows **date, time, reason, file check, every collection** with what
  would change, the deliberate exclusions, and gaps in the backup.
- Confirmation: typed RESTORE plus the owner's **authenticator code** (when set
  up); wrong code logged. The 2-step sign-in gate also applies.
- **One restore at a time** (transaction lock).
- Collection by collection: write, then **read back every record and
  sub-record**; a record Firestore refuses is retried alone, so only it fails.
  **Per-collection result** (Restored / Failed, with reasons); overall
  **"complete" only if every collection passed and the backup was complete**,
  otherwise **"INCOMPLETE"**.
- Live 2-step sign-in level never changed by a restore.
- Progress saved in `meta/restoreStatus` (readable by owner/co-admin, rules
  tested); a cut-off restore is detected and flagged by the morning check; the
  app waits up to 30 minutes and then keeps checking the result.
- Audit trail: *backup-restored*, *backup-restore-problems* (naming failed
  collections and gaps), *backup-restore-refused*.

**Tools** (all refuse to touch the real farm except where noted)

- `tools/staging-drill.js`: one command for the full staging demonstration
  (backup → disaster → check → restore → per-record verification → count
  comparison → report file).
- `tools/check-deployed.js`: compares deployed functions with the repository (read-only).
- `tools/lock-account.js`: emergency lock of a compromised account (works on the
  real project, by design; it only disables and signs out).

**Documentation**: `docs/RECOVERY.md` rewritten: restore checks, excluded-data
policy, monitoring table, staging drill, backup protection (access, tamper
detection, soft delete, encryption), compromised-administrator procedure,
deployed-functions check.

## 4. What was deployed

**Deployed to production on 20 Dec 2026** by the owner (PRs #5, #6, #7, #8
merged; `firebase deploy` of functions and rules from main). Evidence, not
assumption:

| Check | Evidence |
| --- | --- |
| All 151 functions present in `us-central1` | `node tools/check-deployed.js --from-file deployed.json`: MATCH (by name and region; does not show version) |
| New backup code live | Backups made from the app at 09:47 and 10:07 (Nairobi) show **Verified** (1,947 and 1,954 records); the 02:40 weekly backup made by the old code has no badge. The restore preview lists `backupIndex` under "Never in backups", which only the new backup code writes into the file |
| New restore code live | The restore preview asks for the **authenticator code**, which only the new `restoreBackup` requests |
| New app live | Netlify serves `sw.js` **v129** (checked on the live site) and the app shows "Keep the newest 26 saved backups" |

No restore was run on production and no production data was changed by this
work. The rules deploy (`meta/restoreStatus` readable by administrators) is
not shown by these checks: it shows in the Firebase console, Firestore →
Rules, as `match /meta/restoreStatus`.

During the rollout the app's offline copy (service worker) was not bumped in
PR #6, so devices kept the old screens until PR #8 (v129).

## 5. What was tested, and where

**On the Firebase emulators (local copies of Firestore, Storage and Auth), not
on staging.** Each failure below is a real error returned by the emulator,
not a simulated result.

| Your test | Result (emulators) |
| --- | --- |
| 1. Complete backup | 3,907 records in 5 collections, verified by read-back and fingerprint, 0.7 s |
| 2. Backup with multiple collections | Also the basic drill (farm record, finance, settings, incomes, expenses, HR, payroll with history, team list, activity log) and the backup test (every collection either backed up or deliberately skipped, 1,265-record collection in pages of 500) |
| 3. Restore of all collections | After deleting records in every collection: **complete, 4,507/4,507** records and sub-records read back; farm record, settings, payroll history, HR, money all back; newer records kept |
| 4. Large collections | 3,200 attendance records + 600 salary-history entries deleted and fully restored, 6.8 s |
| 5. A collection that fails | Real refusal by Firestore of one record: that collection reported **Failed** with the record and reason; other collections restored; overall **INCOMPLETE**; audit line names it. Restore from an incomplete backup also reported incomplete |
| 6. Unauthorised attempts | Refused: signed out, Financial Staff, co-administrator (even preview), owner without the authenticator step, wrong code (logged), RESTORE not typed, path outside backups. Rules: no browser can read, replace, delete or list backup files or change the fingerprint list |
| 7. Failure notifications | Weekly backup against a storage bucket that refuses writes: failure recorded with the real error, administrator **emailed at once** (captured, not sent), logged, error returned so the scheduler retries; next morning's check flags it and emails again; cleared after a good backup. Cut-off backup and cut-off restore flagged |
| 8. Accidental deletion/modification | Deleted and changed records put back; changed/damaged/other-project backup files refused with nothing written |
| Staging drill tool | Run twice on the emulators (partial damage; every backed-up record deleted): **passed**, 69/69 |
| Retention | Keep 8 with 9 unverified newest: 1 removed, the newest 3 verified kept beyond the limit, list cleaned |

Full automated suite (`cd tests && node run-all.js --rules`, 20 Dec 2026): **577 checks, all passed** (unit, browser end-to-end, and 266 security-rule and backend checks on the emulators). The updated P1 rule checks (backup files and the restore status) were also run on their own afterwards: passed.

### On the staging project (owner's computer, 20 Dec 2026)

`node tools/staging-drill.js --project kenokip-farm-staging-5c97d --wipe`,
real Firestore and Storage, made-up data only. Report:
`docs/drills/drill-report-kenokip-farm-staging-5c97d-2026-12-20T05-25-12-303Z.md`.

| Step | Result |
| --- | --- |
| Before | expenses 30, farms 1, incomes 30, meta 3 |
| Backup | 63 records in 3 collections, read back, fingerprint verified, no errors (11.2 s) |
| Disaster | all 30 expenses and 30 incomes deleted; farm record and `meta/farmProfile` overwritten |
| Preview | fingerprint `d4b776c67e18` verified, 4 collections listed, nothing written |
| Restore | safety backup first, then **complete, 62/62** read back and matched: expenses 30/30, farm 1/1, incomes 30/30, meta 1/1 (22.7 s) |
| After | every collection back to its count; farm record exactly as before; `meta/farmProfile` put back |
| Result | **PASSED**, 61 s |

63 backed up vs 62 restored is expected: `meta/backupStatus` is in the file
but restore never overwrites the live status records (`SKIP_META`).

Not yet tried on staging: the deployed functions (Back up now, scheduled
backups, failure email) and the in-app **Restore everything…** screen with the
authenticator code. These are covered by the emulator tests above. The first
(`--seed`, partial damage) run's report was not received.

## 6. What still needs the owner

1. ~~Create the staging project~~ and ~~run the staging drill~~: **done 20 Dec 2026, passed.**
2. Optional: deploy the functions to staging and try the in-app restore there.
3. Deploy to production (after approval): pull request #6.
4. Turn on PITR, the daily export bucket, soft delete on the storage bucket.
5. Check who has Owner/Editor on the Google Cloud project.
6. Optional: an off-project copy of exports.

## 7. Exact instructions for the owner

**Step 1: staging project** (30 min): follow `docs/setup/SETUP-STAGING.md`
steps 1–4 (create `kenokip-farm-staging`, add its config to `farm.config.js`,
Netlify branch, deploy rules and functions with `--project staging`).

**Step 2: tools on your computer** (5 min):

```bash
git fetch origin && git checkout claude/poultry-repo-review-4mngt6 && git pull
cd functions && npm ci && cd ..
gcloud auth application-default login
```

**Step 3: the staging demonstration** (5 min):

```bash
node tools/staging-drill.js --project kenokip-farm-staging-5c97d --seed
node tools/staging-drill.js --project kenokip-farm-staging-5c97d --wipe
```

Both must end with `DRILL PASSED`. Send me the two `drill-report-…md` files.
Then in the staging app: **Back up now → Show saved backups → Restore
everything…** and try a restore with your authenticator code.

**Step 4: production deploy** (after you approve):

```bash
node tools/check-deployed.js --project kenokip-farm      # see what is live now
cd tests && npm ci && node run-all.js --rules && cd ..    # all must pass
firebase use default
firebase deploy --only functions
firebase deploy --only firestore:rules,storage
```

Then merge pull request #6. Then `node tools/check-deployed.js --project kenokip-farm` must say **MATCH**.
In the app: **Back up now** → the backup shows **Verified**; **Restore
everything…** → look at the preview → **Cancel**.

**Step 5: console settings**: RECOVERY.md §1 (PITR), §2 (export bucket,
permissions, switch on, test), §6.3 (soft delete 30 days), §6.1 (check the
project's Google accounts).

**Rollback**: PHASE-2B-REPORT.md §10. Backups made by the new code open fine
in the old code (the new fields are extra).

## 8. Remaining risks

| Risk | Mitigation |
| --- | --- |
| In-app restore not yet run end to end outside the emulators (only previewed in production, by design) | Optional: deploy functions to staging and run one there |
| PITR and daily export off: excluded data (secrets, birthdays, sensor history) has no copy at all until they are on | Step 5 |
| Backups, exports and data in the same Google Cloud project; a project Owner account can delete all | Short list of Owner accounts with 2-step verification; soft delete; off-project copy |
| Someone with project Owner access could forge a backup and its fingerprint | Same as above |
| The app backup is one file built in memory: comfortable up to a few tens of MB of data (today's farm is far below); beyond that, rely on the managed export | Backup size shown in the app; plan per-record collections (PLAN-NEXT §4) |
| A restore longer than 30 minutes would stop part-way | It is resumable ("add back missing records") and flagged; for very large data use the export/PITR |
| Emailed backup copies are only as safe as the mailbox | Keep the email copy off unless needed |
| Firebase Authentication accounts are not in any automatic backup | `firebase auth:export` now and then (RECOVERY §5.3) |
