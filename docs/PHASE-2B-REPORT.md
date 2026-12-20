# Phase 2B report: infrastructure and disaster recovery

**Date:** 19 December 2026
**Branch:** `claude/poultry-repo-review-4mngt6` (not merged, not deployed)
**Source of truth:** [ARCHITECTURE-REVIEW.md](ARCHITECTURE-REVIEW.md), "Where things stand now".

**Status in one line:** the code, rules, tests and step-by-step guides for every
task are ready on the branch. **Nothing in this phase is deployed, and no
production data or console setting was changed.** The Google and Netlify
console steps are owner actions, listed in section 2, and each needs your
approval before I give the go-ahead to deploy.

Words used below:

- **Done in code**: written and passing automated tests here; not live.
- **Owner action**: a console step only you can do; the guide gives the exact clicks.
- **Verified**: checked by a test or a real run, with the result recorded.

---

## 1. Tasks completed (in code, tested, not deployed)

### Task 1: staging

| Item | State |
| --- | --- |
| App switches to the test project on preview/branch addresses, never on the real address; refuses the real project id as "test"; red bar warns when a preview still uses real data | Done earlier (PR #4); **12 checks** now cover it (`tests/unit/staging.test.js`), including Netlify Deploy Preview addresses (`deploy-preview-N--…`) |
| Separate App Check key for the test project (`staging.appCheckSiteKey`) | Done in code |
| Seed tool for made-up data (`tools/seed-staging.js`): refuses `kenokip-farm` and any project id without staging/test/demo/dev | Done; checked on the emulator ("Seeded demo-kenokip: farm record, 30 incomes, 30 expenses") |
| *Check connections* button (Settings → Team security): tests sign-in, database, functions, file storage, App Check in one tap | Done; browser test |
| Guide: create project, Netlify branch/preview addresses, deploy with `--project staging`, switching environments, how staging is kept away from production | [SETUP-STAGING.md](setup/SETUP-STAGING.md) |
| **The staging Firebase project itself** | **Owner action** (not created yet) |

### Task 2: database recovery

| Item | State |
| --- | --- |
| **Full restore** of every backed-up collection (was: farm record only). Preview first; "only what's missing" or "everything as it was"; never deletes newer records; staff list and change log top-up only; safety backup first; every record read back and counted; owner only; type `RESTORE` | Done (`functions/restore.js`, Settings → Backups → *Restore everything…*) |
| **Backup verification**: each app backup is downloaded again after saving, opened, and every collection count compared; *Verified* pill per backup; failure logged | Done (`functions/farmsettings.js`) |
| **Daily managed export** (all collections, Google's own format) at 03:15 Nairobi, to `gs://kenokip-farm-firestore-backups`; off until ticked in Settings | Done in code; **owner creates the bucket and permissions** |
| **Completion check** of exports: operation status *and* the `overall_export_metadata` file in the bucket | Done |
| **Monitoring and alerts**: 08:00 daily health check; emails administrators and logs *backup-alert* for failed/late/missing exports, no backup in 8 days, unverified backups; shown in *Backup health* | Done |
| Change log stays clean during a restore (server writes during a restore aren't logged as hundreds of edits) | Done (`functions/audit.js`) |
| Retention policy: PITR 7 days, exports 35 days (first 7 locked), app backups newest 26 | Written in [RECOVERY.md](RECOVERY.md); **bucket rule is an owner action** |
| **Point-in-time recovery** | **Owner action** (one switch, guide section 1) |
| Restore drill | **On the emulator: done and passed** (section 4). **On staging: not done** (no staging project yet) |

### Task 3: API key

| Item | State |
| --- | --- |
| Every place the key is used, and which Google services each needs | Listed in [APP-CHECK-AND-API-KEY.md](APP-CHECK-AND-API-KEY.md), Part 1 |
| Exact website and API restrictions; what must **not** be blocked | Written |
| A one-tap check that sign-in, database, functions, storage and App Check still work after the change | Done (*Check connections*) |
| **Applying the restriction** | **Owner action** |

### Task 4: App Check

| Item | State |
| --- | --- |
| Review of the existing client code (reCAPTCHA Enterprise, auto-refresh, off without a key) | Reviewed; unchanged, correct |
| **Functions switch** `ENFORCE_APP_CHECK` (off by default), with 11 functions exempt because their pages can't carry App Check (public order page, order admin page, other farms' licence check, receipt check) | Done (`functions/mfaGate.js`); **5 checks** run the real request handler: off → answered; on → refused (401); exempt → answered; exempt list exact |
| Monitoring: console figures for Firestore/Storage, a Logs Explorer query for functions (`verifications.app != VALID`), a weekly table to fill in | Written |
| Enforcement plan: Firestore → Storage → functions, two days apart, only after 7 days above 99 % verified; one-step undo each | Written |
| **reCAPTCHA key, monitoring, enforcement** | **Owner action**; **not enforced anywhere** |

### Task 5: MFA (2-step sign-in)

| Item | State |
| --- | --- |
| Policy levels: nobody (default) / owner / owner + co-admins / everyone who handles money | Done; Settings → Team security |
| Enforced in the app, **database rules**, **file rules** and **every backend function**, so a stolen password alone opens nothing | Done |
| Uses the authenticator app staff already use for the Finance portal | Done |
| Recovery: 8 one-time recovery codes; owner can reset a teammate's authenticator (new button); owner emergency tool `tools/reset-mfa.js` | Done |
| Lock-out safety: changing the level needs the owner's current code; people not set up are walked through setup after their password; 5 wrong codes = 15-minute lock, logged | Done |
| Migration plan (owner first, then money handlers, with checks between) | [MFA.md](MFA.md) |
| **Turning it on** | **Not on.** Stays *Nobody* after deploy until you choose a level |

### Task 6: plan for the remaining findings

[PLAN-NEXT.md](PLAN-NEXT.md): dependency upgrades (with today's `npm audit`
figures), team contact privacy, CSP enforcement, per-record collections,
functions region. Order, size, risk, undo. Nothing started.

### Task 7: tests

New automated checks this phase (all passing):

| File | Checks | What |
| --- | --- | --- |
| `tests/rules/restore.test.mjs` | 26 | Full restore drill on the emulator (backup → damage → preview → restore → verify) and the health check rules |
| `tests/e2e/recovery.test.js` | 9 | Restore screens, Verified pill, daily export setting |
| `tests/unit/mfa.test.js` | 26 | Who is covered, token checks, function gate, exemptions, recovery codes, App Check option handling |
| `tests/rules/mfa.test.mjs` | 16 | Database and file rules with and without a verified sign-in |
| `tests/e2e/mfa.test.js` | 16 | Code screen, setup, recovery codes, policy switch, connection check, lost-phone reset |
| `tests/rules/resetmfa.test.cjs` | 4 | Emergency tool, against the Auth emulator |
| `tests/unit/staging.test.js` | 12 | Real/test project selection, seed tool guard |
| `tests/unit/appcheck.test.js` | 5 | App Check switch on the real request handler |
| **Total new** | **114** | |

Full suite result: see section 4.3.

---

## 2. Tasks requiring owner action

In this order. Each links to exact steps. Please tell me before each
production step so I can confirm; nothing here is urgent enough to rush.

| # | Action | Where | Time | Production? |
| --- | --- | --- | --- | --- |
| 1 | Review and approve this branch; then merge and deploy (section 9) | GitHub, terminal | 20 min | **Yes** |
| 2 | Create the staging project and connect Netlify branch/preview addresses | [SETUP-STAGING.md](setup/SETUP-STAGING.md) | 30 min | No |
| 3 | Run restore drill A on staging and fill in the drill log | [RECOVERY.md §5.1](RECOVERY.md) | 20 min | No |
| 4 | Turn on point-in-time recovery | [RECOVERY.md §1](RECOVERY.md) | 2 min | **Yes** (setting only, no data change) |
| 5 | Create the export bucket, retention rule, permissions; tick *Daily full export*; run once; check the contents | [RECOVERY.md §2](RECOVERY.md) | 15 min | **Yes** (new bucket) |
| 6 | Run restore drill B (export → throw-away database → delete) | [RECOVERY.md §5.2](RECOVERY.md) | 20 min | Reads production export; writes only the throw-away database |
| 7 | Restrict the web API key, then *Check connections* | [APP-CHECK-AND-API-KEY.md Part 1](APP-CHECK-AND-API-KEY.md) | 15 min | **Yes** (undo in 5 min) |
| 8 | Create the reCAPTCHA key; add it to `farm.config.js`; monitor for 1–2 weeks | [Part 2.2–2.3](APP-CHECK-AND-API-KEY.md) | 15 min + weekly look | **Yes** (reports only) |
| 9 | Set up your authenticator, print recovery codes, set MFA to *Owner only* | [MFA.md §3](MFA.md) | 10 min | **Yes** |
| 10 | Later: enforce App Check; extend MFA to money handlers | the same guides | — | **Yes**, separate approval |

---

## 3. Staging details

| | |
| --- | --- |
| Project id to create | `kenokip-farm-staging` (any id containing *staging* works with the seed tool) |
| Region | Firestore `eur3`, same as production |
| Firebase CLI alias | `staging` (`firebase use --add`) |
| Web addresses | `staging--kenokipfarm.netlify.app` (branch deploy), `deploy-preview-N--kenokipfarm.netlify.app` (every pull request), `<branch>--kenokipfarm.netlify.app` (branch deploys) |
| How the app knows | `farm.config.js` → `staging.firebase` (filled in by you after creating it); yellow bar when on the test project; red bar if a preview is still using production |
| Data | Made up only: `node tools/seed-staging.js --project kenokip-farm-staging`. No real staff, salaries or money records. Production exports must never be imported into staging (drill B uses a throw-away database instead) |
| Payments | No real keys; sandbox keys only, or none ("Payments are paused") |
| Can staging change production? | No: separate project, separate accounts (a staging sign-in has no token for production, so production rules refuse it), the app refuses the real project id as staging, the seed tool refuses it, deploys need `--project staging`. Checked by `tests/unit/staging.test.js`. Final check after creation: the staging test account must **not** appear in production's Authentication → Users |
| Status | **Not created.** Not verified against a real staging project |

---

## 4. Backup and restore test results

### 4.1 What was actually run

The restore drill ran on the **Firestore emulator** (Google's local copy of
Firestore), because the staging project doesn't exist yet. It uses the same
code that will run live.

| Step | Result |
| --- | --- |
| Make a backup of a sample farm | 91 records. **Verified after saving**: file downloaded again, opened, counts matched |
| Damage the data (delete records, change the farm record, corrupt an expense, delete HR records and salary history) | — |
| Preview | Counts correct per part; **nothing written**; restore without typing RESTORE refused |
| Restore "only what's missing" | **Verified 95 / 95** |
| Restore "everything as it was" | **Verified 95 / 95**. Farm record exactly as backed up; corrupted expense restored; HR records and 3 salary-history entries back; finance with dates back; settings back |
| Safety | Change log not overwritten; records made after the backup kept; staff list topped up only; safety backup made before restoring; restore marker cleared afterwards |
| Health check | 5 monitor cases (failed export, late export, old backup, unverified backup, all good) correct |
| Time | **3.4 seconds** for the whole drill |

### 4.2 Not yet tested (honestly)

- Drill A on a real staging project: **not done** (needs owner action 2).
- Daily managed export to a real bucket and import (drill B): **not done**
  (needs owner actions 5–6). The export code is tested only up to the Google
  API call, which the emulator doesn't provide.
- PITR: **not on**, so not tested.
- No backup has been marked successful without its contents being checked:
  app backups are checked record by record; exports are only marked OK when
  the export's metadata file exists in the bucket.

### 4.3 Full test suite

`cd tests && node run-all.js --rules`, run on 19 December 2026 after all Phase 2B changes: **498 checks in 22 groups, all passed, none skipped** (384 before this phase + 114 new). That covers unit tests, 16 browser (end-to-end) test files, and 194 rule and backend checks on the Firebase emulators (Firestore, Storage, Auth). The same suite runs on GitHub for every push.

---

## 5. API key verification

**Not applied, so not verified live.** What is ready:

- The list of users of the key and the exact restriction (websites + 7 APIs).
- Why it won't break the licence check on sold farms' sites and the public
  order page: those only call backend functions, and callable functions don't
  check the API key. (Still to be confirmed on one sold farm, step 6 of the
  checklist.)
- A one-tap check in the app and a 6-step manual checklist, with the undo.

## 6. App Check monitoring results

**No monitoring data yet**: App Check has no site key, so it isn't running.
What is ready: the functions switch (tested), the monitoring queries and the
weekly table to fill in. **Not enforced anywhere**, and the plan requires 7
days above 99 % verified before any enforcement, with your approval.

## 7. MFA status

| | |
| --- | --- |
| Code | Done, 62 checks across rules, functions, app and the emergency tool |
| Deployed | No |
| Turned on | No. Default after deploy is *Nobody*: sign-in unchanged for everyone |
| Who should be covered first | You (owner), then co-admins and Financial Staff |
| Recovery | Recovery codes; owner resets a teammate's authenticator; emergency tool for the owner |
| Lock-out risk | Low: a level can only be set with a working code; uncovered people unaffected; not-set-up people are guided through setup, not refused |

## 8. Remaining risks

| Risk | Severity | Mitigation / plan |
| --- | --- | --- |
| No staging project yet: deploys go straight to production | High | Owner action 2, before the next feature |
| Daily export and PITR off: anything older than the last weekly app backup can't be recovered beyond what that backup has; no protection for secrets/private profiles | High | Owner actions 4–5 |
| Backups sit in the same project as the data | Medium | Second bucket in another Google Cloud project (PLAN-NEXT, "Also still open") |
| Staff can still edit whole lists in the farm record (limited to 5 removals per save, logged) | Medium | Per-record collections (PLAN-NEXT §4) |
| Password-only sign-in until MFA is turned on | Medium | Owner action 9 |
| API key unrestricted; App Check off | Medium | Owner actions 7–8 |
| Backend libraries have security advisories (2 critical, 4 high, mostly indirect) | Medium | PLAN-NEXT §1, on staging first |
| Team members can see each other's email and phone | Low | PLAN-NEXT §2 |
| CSP in report-only mode | Low | PLAN-NEXT §3 |
| Functions in the USA, database in Europe | Low | PLAN-NEXT §5 |
| Firebase Auth accounts are not in Firestore exports | Low | `firebase auth:export` now and then (RECOVERY §5.3) |
| MFA is the app's own design, not Firebase's built-in MFA (the app's Firebase library version can't use it) | Low | Enforced in rules and functions, not only the app; can be swapped later |

## 9. Deployment instructions (only after your approval)

From your computer, in the project folder:

```bash
git fetch origin
git checkout claude/poultry-repo-review-4mngt6 && git pull
cd functions && npm ci && cd ..
cd tests && npm ci && node run-all.js --rules && cd ..    # all checks must pass

firebase use default                                    # the real project
firebase deploy --only functions                        # 1st: new functions
firebase deploy --only firestore:rules,storage          # 2nd: rules
```

Then open a pull request from this branch into `main` and merge it. Netlify
deploys the app (cache version v128). Then:

1. Open the app, sign in, **Settings → Team security → Check connections**: all ✓.
2. **Settings → Backups → Back up now**: the new backup shows **Verified**.
3. **Restore everything…** on that backup → look at the preview → **Cancel**
   (don't restore).
4. 2-step sign-in shows **Nobody**. Leave it until owner action 9.
5. Next morning: *Backup health* shows a check at 08:00.

New backend functions in this deploy: `restoreBackup`, `dailyExport`,
`backupHealthCheck`, `getMfaStatus`, `verifySignInMfa`,
`createRecoveryCodes`, `setMfaPolicy`. Changed: backup functions, role
changes (now set the MFA flag when a policy is on), authenticator set-up,
change log, the 11 App Check-exempt functions (option only).

## 10. Rollback instructions

| What | How | Data effect |
| --- | --- | --- |
| MFA causes trouble | Settings → Team security → *Nobody* (needs your code). Locked out: `node tools/reset-mfa.js --project kenokip-farm --email <you>` | None |
| App | Netlify → Deploys → the previous deploy → **Publish deploy** | None |
| Rules | `git checkout 8146b12 -- firestore.rules storage.rules` then `firebase deploy --only firestore:rules,storage`, then `git checkout HEAD -- firestore.rules storage.rules` | None |
| Functions | From a checkout of `main` before the merge (`git checkout 8146b12`): `cd functions && npm ci && cd .. && firebase deploy --only functions`. Answer **No** when asked to delete the new functions (they're harmless unused), or **Yes** to remove them | None |
| A restore went wrong | Settings → Backups → restore the `before-restore` backup made automatically just before it | Puts records back as they were before the restore |
| Daily export | Untick *Daily full export* | None; existing exports stay in the bucket |
| API key / App Check | See the rollback table in [APP-CHECK-AND-API-KEY.md](APP-CHECK-AND-API-KEY.md) | None |

Roll back MFA **before** rolling back rules or functions if a level is on, so
no one is left with a flag the old version doesn't understand. (With the old
rules the flag is simply ignored, so this is a precaution, not a requirement.)
