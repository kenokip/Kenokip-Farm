# Database recovery: backups, exports and restores

This page says how the farm's records are protected, what the owner must
switch on in the Google consoles, and how to practise a restore without
touching the real farm.

There are three layers. Each one covers a different kind of accident.

| Layer | What it protects against | How far back | Who turns it on | Status |
| --- | --- | --- | --- | --- |
| **Point-in-time recovery (PITR)** | A bad change or delete in the last few days. Lets you read or copy the database as it was at any minute. | 7 days | Owner, Google Cloud console (section 1) | Code needs nothing. **Owner action.** |
| **Daily managed export** | Losing more than 7 days, or a whole-database accident. A full Google copy of every collection in a separate bucket. | Whatever the bucket keeps (35 days suggested) | Owner creates the bucket (section 2), then ticks *Daily export* in Settings | Code ready, **off until switched on.** |
| **App backup** (weekly, *Back up now*, before money moves) | Mistakes inside the app. Restorable from Settings by the owner, without any console. | The newest 26 | Already on | Code ready; now checked after every save and restorable in full. |

A health check runs every morning at 08:00 Nairobi time. It emails the
administrators and adds a *Backup problem* line to the change log if any
layer is late, failed or incomplete (section 4).

---

## 1. Turn on point-in-time recovery (owner, 2 minutes)

1. Open <https://console.cloud.google.com/firestore/databases?project=kenokip-farm>.
2. Click **(default)** → **Disaster recovery** → **Edit** next to
   *Point-in-time recovery* → **Enable** → **Save**.

Or from a computer with `gcloud`:

```bash
gcloud firestore databases update --database='(default)' --enable-pitr --project kenokip-farm
gcloud firestore databases describe --database='(default)' --project kenokip-farm | grep -i pointInTime
```

The second command should print `pointInTimeRecoveryEnablement: POINT_IN_TIME_RECOVERY_ENABLED`.

**Cost:** storage for the extra versions, roughly the size of the database
again. At the farm's size this is cents per month.

**Using it** (only after an accident, and into a *new* database so the real
one is never overwritten):

```bash
# Copy the whole database as it was at a given minute into a new database called "recovered"
gcloud firestore databases clone --source-database='projects/kenokip-farm/databases/(default)' \
  --snapshot-time=2026-12-20T07:15:00Z --destination-database=recovered --project kenokip-farm
```

Then compare or copy the records you need from `recovered` and delete it
afterwards (`gcloud firestore databases delete --database=recovered`).

---

## 2. Switch on the daily managed export (owner, 10 minutes)

### 2.1 Create the bucket with a retention rule

```bash
# Same region family as the database (eur3 → EU multi-region)
gcloud storage buckets create gs://kenokip-farm-firestore-backups \
  --project kenokip-farm --location=EU --uniform-bucket-level-access --public-access-prevention

# Delete exports older than 35 days
cat > /tmp/lifecycle.json <<'EOF'
{"rule":[{"action":{"type":"Delete"},"condition":{"age":35}}]}
EOF
gcloud storage buckets update gs://kenokip-farm-firestore-backups --lifecycle-file=/tmp/lifecycle.json

# Optional but recommended: nobody (including a mistake) can delete an export for its first 7 days
gcloud storage buckets update gs://kenokip-farm-firestore-backups --retention-period=7d
```

The name `kenokip-farm-firestore-backups` is what the backend expects. To use
another name, type it in **Settings → Backup & data → Export bucket**.

A copy in a **separate Google Cloud project** protects against losing the
whole project. That is optional and can come later: create the bucket in the
other project instead, and give the farm's Firestore service agent (below)
the same role on it.

### 2.2 Give the backend permission

The scheduled function runs as the default compute service account, and
Firestore writes the files with its own service agent. The project number is
`386891888391`.

```bash
P=kenokip-farm; N=386891888391
# The function may start and check exports
gcloud projects add-iam-policy-binding $P \
  --member=serviceAccount:$N-compute@developer.gserviceaccount.com \
  --role=roles/datastore.importExportAdmin
# The function may list the bucket to check an export finished
gcloud storage buckets add-iam-policy-binding gs://kenokip-farm-firestore-backups \
  --member=serviceAccount:$N-compute@developer.gserviceaccount.com --role=roles/storage.objectViewer
# Firestore itself may write the export files
gcloud storage buckets add-iam-policy-binding gs://kenokip-farm-firestore-backups \
  --member=serviceAccount:service-$N@gcp-sa-firestore.iam.gserviceaccount.com --role=roles/storage.admin
```

### 2.3 Switch it on and test it

1. Deploy the functions (see the Phase 2B report, *Deployment*).
2. In the app: **Settings → Backup & data → tick "Daily full database export by Google" → Save.**
3. Run it once now instead of waiting for 03:15:

   ```bash
   gcloud scheduler jobs run firebase-schedule-dailyExport-us-central1 --location=us-central1 --project kenokip-farm
   ```

4. A few minutes later, check the contents (not only that a folder exists):

   ```bash
   gcloud storage ls gs://kenokip-farm-firestore-backups/
   gcloud storage ls -r gs://kenokip-farm-firestore-backups/<newest folder>/ | head -40
   ```

   The folder must contain `<folder>.overall_export_metadata` and one
   `all_namespaces/kind_<collection>/` folder per collection (farms, incomes,
   expenses, hrRecords, users, auditLog, …). The next morning's health check
   records the result in **Settings → Backup & data → Backup health**.

### 2.4 Retention summary

| Copy | Kept for | Where | Who can change it |
| --- | --- | --- | --- |
| PITR versions | 7 days | Firestore | Google Cloud console |
| Daily export | 35 days (lifecycle rule), first 7 days locked | `gs://kenokip-farm-firestore-backups` | bucket lifecycle (section 2.1) |
| App backups | newest **26** by default; the owner sets 8–200 in **Settings → Backup & data → Keep the newest …** | Storage `backups/` | owner, in the app |
| Deleted app backup files | 7 days by default (Cloud Storage soft delete; 30 days recommended, section 6.3) | the farm's storage bucket | Google Cloud console |
| Emailed app backup (optional) | as long as the mailbox keeps it | administrators' email | each administrator |

Old app backups are removed only **after** a new backup has been saved and
passed its check, and the newest 3 checked backups are always kept even past
the limit, so a run of failed backups can never delete the good ones.

---

## 3. Restoring from an app backup (in the app)

**Settings → Backup & data → Show saved backups.** Each backup shows a
**Verified** pill: after it was saved, the backend downloaded it again,
opened it, compared its SHA-256 fingerprint and every collection count.
Hover the pill to see the fingerprint.

- **Restore farm record**: the old behaviour, only the main farm record.
- **Restore everything…**: every collection in the backup (farm record,
  settings, finance, incomes, expenses, HR records with salary history, staff
  list, attendance, and the rest). Owner only.

### 3.1 Checks before anything is written

"Restore everything" always opens a **preview** first and writes nothing
until you confirm. Before the preview is even shown, the file is checked:

| Check | If it fails |
| --- | --- |
| The file's fingerprint matches the one recorded when it was made (kept in a server-only list, `backupIndex`, and on the file) | **Refused**: "Failed check — the file is not the one that was saved". |
| The file opens and is a farm backup with a farm record | **Refused**: "Unreadable". |
| Every collection has the number of records recorded when it was made | **Refused**, naming the collection. |
| The backup was made on this Firebase project | **Refused** (stops the real farm's backup going onto the test copy, or the other way round). |
| Older backup made before fingerprints existed | Allowed only after ticking *"I accept restoring a backup that can't be proven unchanged"*. |
| The backup itself was incomplete when made | Shown in red; the restore is reported **incomplete** at the end. |
| Another restore is running | **Refused** until it finishes (one restore at a time). |

The preview shows the backup's **date and time**, what made it, the file
check, and per collection: records in the backup, missing now (would be
added back), different now, and records that exist only now (always kept).

### 3.2 Confirming

You choose:

- **Add back missing records only** (safe default, safe to repeat): creates
  records that were deleted, leaves every existing record as it is.
- **Also put back changed records**: also overwrites records that changed.

Then type `RESTORE` and, if you have an authenticator app set up, your
current **6-digit code**. A wrong code is refused and logged.

### 3.3 What the restore does

- A fresh **safety backup** (`before-restore`) is made first. If it fails or
  fails its check, nothing is written. To undo a restore, restore that one.
- Each collection is written and then **every record and sub-record is read
  back** and compared with the backup.
- Records made after the backup are **never deleted**.
- The staff list and the change log are only topped up, never overwritten.
- The live **2-step sign-in level** is never changed by an old copy.
- The result lists **every collection as Restored or Failed**, with the
  records checked and the reason for any failure. The heading says
  **"Restore complete and checked"** only if every collection passed and the
  backup itself was complete; otherwise **"Restore INCOMPLETE"**.
- Progress is saved as it goes (`meta/restoreStatus`). If the restore is cut
  off (lost connection, server time limit), the app keeps checking and shows
  the result when it finishes; the morning check flags a restore that never
  finished. Running it again with *Add back missing records* is safe.
- A line goes into the change log: *backup-restored*,
  *backup-restore-problems* (naming failed collections) or
  *backup-restore-refused*.

### 3.4 What is not in app backups, and how it is recovered

These are left out on purpose (see `BACKUP_SKIP` in
`functions/farmsettings.js`). The daily managed export and PITR **do**
include them, so they are recoverable from those, never from a file that may
be emailed.

| Collection | Why it is left out | If lost | Kept for |
| --- | --- | --- | --- |
| `security` | password/PIN hashes, authenticator secrets, recovery codes | Each person sets up their authenticator and Finance PIN again (Settings → Your account); or restore from the managed export/PITR | as long as the account exists |
| `privateProfiles` | dates of birth, behind the Birthday PIN | Staff re-enter them; or from the managed export/PITR | as long as the person is on the team |
| `sensorDevices` | sensor box key hashes | Re-pair each box (SETUP-SENSORS.md) | until the box is removed |
| `sensorLatest`, `sensorDays` | live and raw sensor readings; large | Refilled by the boxes within minutes; history from the managed export | `sensorDays`: as configured in sensor settings |
| `rateLimits` | temporary anti-spam counters | Nothing to do | hours |
| `farmsPublic` | public copy of the farm list | Rebuilt automatically from the farm record | — |
| `appUpdateFor` | temporary "please refresh" signals | Nothing to do | days |
| `backupIndex` | the list of backup fingerprints | Rebuilt by the next backups; older files then show "can't be proven unchanged" | as long as the backup file |
| Sign-in accounts (Firebase Authentication) | not in Firestore at all | `firebase auth:export` copy (section 5.3) | — |

### 3.5 Restoring on the test copy (staging)

The same **Restore everything…** works on the staging app with staging's own
backups. A backup made on the real farm is refused on staging (and the other
way round), because staging must never hold real staff or money records. To
practise with a real backup, use drill B (section 5.2), which uses a
throw-away database inside the real project.

---

## 4. Monitoring and alerts

| Event | What happens |
| --- | --- |
| Weekly backup fails (any error, e.g. storage refused) | Recorded in `meta/backupStatus.lastAppBackupFailure`, **emailed to administrators at once**, change-log line *backup-failed*, and Cloud Scheduler **retries up to twice**. |
| A backup is cut off (time limit, crash) | Its start is recorded before it begins; the morning check flags "started but never finished". The scheduler retries it. |
| *Back up now* fails | The owner sees the reason; recorded and logged as above. |
| Backup made but its read-back check fails | File marked *Check failed*, change-log line *backup-unverified*, old backups **not** pruned. |
| Daily export fails to start | Recorded, logged, retried up to twice; the morning check emails if it still failed. |
| Daily export never finishes or its files are missing | Morning check marks it failed and emails. |
| A restore is cut off, or the last restore was incomplete | Morning check emails. |
| Every morning at 08:00 | `backupHealthCheck` writes `meta/backupStatus.lastCheck` (shown under **Backup health**) and emails administrators if anything above is wrong, or no app backup in 8 days, or no export in 30 hours. |

The health check is itself a scheduled function: if it stops running, *Backup
health* in the app shows the date of the last check, so a stale date is the
sign to look.

Logs: Google Cloud console → **Logging → Logs Explorer**, query
`resource.labels.service_name=("weeklybackup" OR "dailyexport" OR "backuphealthcheck" OR "restorebackup" OR "backupnow")`.

---

## 5. Restore drill (do this every 3 months)

**Never practise on the real database.**

### 5.1 Drill A: full backup and full restore on the test copy (one command)

Needs the staging project ([SETUP-STAGING](setup/SETUP-STAGING.md)), with
its rules and functions deployed. From the project folder on your computer:

```bash
gcloud auth application-default login
cd functions && npm ci && cd ..
node tools/staging-drill.js --project kenokip-farm-staging --seed          # first time: adds made-up data
node tools/staging-drill.js --project kenokip-farm-staging --wipe          # the full drill
```

If the project's storage bucket isn't `kenokip-farm-staging.firebasestorage.app`,
add `--bucket <name>` (Firebase console → Storage shows it).

The tool refuses any project that isn't clearly a test copy. It uses the same
backup and restore code as the app and:

1. counts every collection;
2. makes a full backup and checks it (read back, fingerprint, counts);
3. with `--wipe`, deletes **every backed-up record** (without `--wipe`: a third
   of each collection, and overwrites the farm record and a settings record);
4. checks the file and previews the restore, then restores everything;
5. reads back every record and sub-record, and compares every collection's
   count with step 1;
6. writes `drill-report-<project>-<time>.md`. **Send me that file** (or paste
   it) and I'll check it and add it to the log below.

Also try it in the staging app once: **Back up now → Restore everything…**,
to see the screens.

### 5.2 Drill B: managed export, into a throw-away database

This uses a real export, so it must not go into staging. It goes into a
separate database inside the real project, which the app never reads, and is
deleted at the end.

```bash
P=kenokip-farm
gcloud firestore databases create --database=restore-drill --location=eur3 --project $P
gcloud firestore import gs://kenokip-farm-firestore-backups/<newest folder> --database=restore-drill --project $P
# Compare a few counts with the real database (console → Firestore → switch database), then:
gcloud firestore databases delete --database=restore-drill --project $P
```

Record the folder, the time the import took and the counts compared.

### 5.3 Signing-in accounts

Firestore exports do not include Firebase Authentication accounts. Keep an
occasional copy:

```bash
firebase auth:export auth-backup.json --format=json --project kenokip-farm
```

Store it offline (it contains email addresses and password hashes). To restore
accounts: `firebase auth:import auth-backup.json --hash-algo=SCRYPT …` with the
hash settings from **Authentication → Users → ⋮ → Password hash parameters**.

### 5.4 Drill log

| Date | Drill | Where | Result | Time |
| --- | --- | --- | --- | --- |
| 19 Dec 2026 | A, full app restore | Firestore emulator, automated (`tests/rules/restore.test.mjs`) | 95/95 verified | 3.4 s |
| 20 Dec 2026 | A, large collections and failure cases | Firestore + Storage emulators, automated (`tests/rules/dr.test.mjs`, 53 checks) | Backup of 3,907 records verified. Full restore after deleting 3,200 attendance records and 600 salary-history entries: **complete, 4,507/4,507** read back. Failing collection reported incomplete, others restored. Changed, damaged, other-project and unproven files refused. Unauthorised attempts refused. Failure emails sent. | backup 0.7 s, restore 6.8 s |
| 20 Dec 2026 | A, `tools/staging-drill.js` (both modes) | Emulators (`tests/rules/tools.test.cjs`) | Passed: 69/69 after deleting every backed-up record | 0.2 s |
| 20 Dec 2026 | A, `tools/staging-drill.js --wipe` | Staging project `kenokip-farm-staging-5c97d`, real Firestore and Storage, made-up data | **Passed**: backup of 63 records verified; every expense and income deleted, farm and settings records overwritten; restore **complete, 62/62** read back; counts and farm record as before. Report in `docs/drills/` | backup 11 s, restore 23 s |
| — | B, managed export | `restore-drill` database | **Not done yet**: export not switched on. Owner action. | — |

---

## 6. Protecting the backups themselves

### 6.1 Who can read, change or delete backups

| Who | App backup files (`backups/`) | Backup list (`backupIndex`) | Daily exports |
| --- | --- | --- | --- |
| Anyone using the app (including the owner) | **No** direct access: Storage rules deny every path except profile photos and attachments (tested). The owner downloads and restores only through owner-only backend functions, each logged. | No (Firestore rules: server-only, tested) | No |
| Backend functions | Read, write, prune | Read, write | Start and check |
| Google accounts with Owner/Editor/Storage Admin on the project | Yes | Yes | Yes |

So the real risk is the Google accounts on the project. Check who they are:

```bash
gcloud projects get-iam-policy kenokip-farm --format="table(bindings.role,bindings.members)"
```

Keep that list to the owner (and a trusted backup person). Turn on 2-step
verification on those Google accounts.

### 6.2 Changes are detected

Every app backup's SHA-256 fingerprint is stored in two places that a browser
can't change. A restore refuses a file whose fingerprint doesn't match. Someone
who can change both (a Google account with project Owner access) could still
forge a backup; that is why that list of accounts must be short.

### 6.3 Deletion protection (owner, 2 minutes)

App backups live in the farm's main storage bucket, whose files can't be locked
(the app must be able to prune old backups). Turn on a longer **soft delete**,
so a deleted backup file can be recovered for 30 days:

```bash
gcloud storage buckets describe gs://kenokip-farm.firebasestorage.app --format="default(soft_delete_policy)"
gcloud storage buckets update gs://kenokip-farm.firebasestorage.app --soft-delete-duration=30d
# To recover a deleted backup file:
gcloud storage ls --soft-deleted gs://kenokip-farm.firebasestorage.app/backups/
gcloud storage restore gs://kenokip-farm.firebasestorage.app/backups/<file>#<generation>
```

The daily export bucket gets a 7-day **retention lock** (section 2.1), so nobody
can delete those for the first week. For protection against losing the whole
Google Cloud project, copy exports to a bucket in a **separate project**
(PLAN-NEXT, "Also still open").

### 6.4 Encryption

- Files in Cloud Storage and the database are encrypted at rest by Google
  (AES-256) and in transit (HTTPS). Nothing to switch on.
- The **emailed** weekly backup is protected only by the mailbox. It contains
  staff and money records. Leave *Also email me the backup file* off unless you
  need an off-site copy, and never forward it.
- Customer-managed encryption keys (CMEK) are possible but add cost and a way
  to lock yourself out; not recommended at this size.

---

## 7. Compromised administrator account

If the owner's or a co-administrator's password, phone or email is stolen, or
you see changes in the change log you didn't make:

1. **Lock the account** from a computer signed in with the owner's Google
   account (works even if the attacker changed things in the app):

   ```bash
   gcloud auth application-default login
   cd functions && npm ci && cd ..
   node tools/lock-account.js --project kenokip-farm --email <their email>
   ```

   This disables the sign-in, signs them out of every device, clears their
   authenticator and recovery codes, and logs it. (Without a computer:
   Firebase console → **Authentication → Users** → the person → **Disable
   account**.)
2. **Secure the email account** of that person (password, 2-step
   verification): Firebase password resets go there.
3. **Check what changed**: Settings → Activity log, and
   `backup-*` lines. Check **Team** for new administrators or role changes, and
   **Settings → Team security** for the 2-step sign-in level.
4. **Check the Google accounts** on the project (section 6.1) and remove any you
   don't recognise.
5. **Rotate secrets** if an administrator with access to them was compromised:
   M-Pesa and IntaSend keys (`firebase functions:secrets:set …`, see
   SETUP-MPESA.md), the webhook secret, the email app password.
6. **Repair data**: restore from a backup made **before** the first bad change
   (*Restore everything…*, "Also put back changed records"); for anything older
   than the app backups, use PITR (section 1) or the daily export.
7. **Unlock**: set a new password (Firebase console → Authentication → Users →
   ⋮ → Reset password, or "Forgot password" in the app), then
   `node tools/lock-account.js --project kenokip-farm --email <email> --unlock`.
   They set up the authenticator again at the next sign-in.
8. If the **owner** is locked out of 2-step sign-in as well, see MFA.md
   (`tools/reset-mfa.js`).

---

## 8. Do the deployed functions match the code?

Merged code is not live until it is deployed. To check, from the project folder:

```bash
firebase login
cd functions && npm ci && cd ..
node tools/check-deployed.js --project kenokip-farm
```

It lists functions in the code that are **not deployed** and deployed functions
that are no longer in the code. It changes nothing. It compares **names and
regions only**: when a change edits existing functions (no new names), MATCH
appears before and after the deploy alike. The Firebase CLI's listing has no
deploy times, so to see that the new code is live, check **Last deployed** in
the Firebase console (**Build → Functions**) and try the changed feature in
the app.

If the tool can't start the Firebase CLI (for example on Windows), save the
listing yourself and compare from the file:

```bash
firebase functions:list --json --project kenokip-farm > deployed.json
node tools/check-deployed.js --from-file deployed.json
```
