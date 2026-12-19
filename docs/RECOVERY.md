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
another name, type it in **Settings → Backups → Export bucket**.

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
2. In the app: **Settings → Backups → tick "Daily full export" → Save.**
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
   records the result in **Settings → Backups → Backup health**.

### 2.4 Retention summary

| Copy | Kept for | Where |
| --- | --- | --- |
| PITR versions | 7 days | Firestore |
| Daily export | 35 days (lifecycle rule), first 7 days locked | `gs://kenokip-farm-firestore-backups` |
| App backups | newest 26 (about 6 months of weekly ones) | Storage `backups/` |
| Emailed app backup (optional) | as long as the mailbox keeps it | administrators' email |

---

## 3. Restoring from an app backup (in the app)

**Settings → Backups.** Each backup now shows a **Verified** pill: after it was
saved, the backend downloaded it again, opened it and checked every collection
count. An unverified backup says why.

- **Restore farm record**: the old behaviour, only the main farm record.
- **Restore everything…**: every collection in the backup (farm record,
  settings, finance, incomes, expenses, HR records with salary history, staff
  list, attendance, and the rest). Owner only.

"Restore everything" always shows a **preview** first and writes nothing until
you confirm. The preview lists, per part, how many records the backup has,
how many would be created, how many differ from today, and how many exist
today but are not in the backup. You then choose:

- **Only put back what is missing** (safe default): creates records that were
  deleted, leaves every existing record as it is today.
- **Put everything back as it was**: also overwrites records that changed.

Either way:

- Records made after the backup are **never deleted**.
- The staff list and the change log are only topped up, never overwritten, so
  people keep their current roles and the history of the restore itself stays.
- A fresh **safety backup** (`before-restore`) is made first. If the restore was
  a mistake, restore that one.
- Every record is read back afterwards and counted; the result shows
  *verified n of n* and any problems, and a line goes into the change log.
- You must type `RESTORE` to confirm.

Not in app backups (by design): security secrets, private profiles, sensor
readings, rate-limit counters, the public farm list. Those come back from the
managed export or PITR.

---

## 4. Monitoring and alerts

`backupHealthCheck` runs at 08:00 Nairobi time and writes the result to
`meta/backupStatus.lastCheck`, which **Settings → Backups → Backup health**
shows. It raises an alert (email to administrators + change-log line
*backup-alert*) when:

- the last managed export failed, or is still running after a long time;
- no export finished in the last 30 hours (only when daily export is on);
- no app backup in the last 8 days;
- the last app backup had errors, or failed the read-back check.

Every app backup is verified straight after it is written. A failed check
writes *backup-unverified* to the change log and marks the file.

To see the raw logs: Google Cloud console → **Logging**, query
`resource.labels.function_name=("dailyexport" OR "backuphealthcheck")`.

---

## 5. Restore drill (do this every 3 months)

**Never practise on the real database.** There are two drills.

### 5.1 Drill A: app backup, on the test copy

On the staging project (see [SETUP-STAGING](setup/SETUP-STAGING.md)), which
holds only made-up data:

1. `node tools/seed-staging.js --project kenokip-farm-staging` (refuses to
   run against the real project).
2. In the staging app: **Back up now** → check it says **Verified**.
3. Delete two expenses, edit the farm name, delete an HR record.
4. **Restore everything… → preview**: check the counts make sense.
5. Restore with *only what is missing*, then with *everything as it was*.
6. Check: the deleted records are back, the farm name is back, records made
   after the backup are still there, the change log has the restore line.
7. Note the date, counts and time taken in the drill log below.

### 5.2 Drill B: managed export, into a throw-away database

This uses a real export, so it must not go into staging (staging must never
hold real staff or money records). It goes into a separate database inside the
real project, which the app never reads, and is deleted at the end.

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
| 19 Dec 2026 | A, full app restore | Firestore emulator, automated (`tests/rules/restore.test.mjs`) | Backup verified (91 records). Preview correct, nothing written. Top-up restore verified 95/95, full restore verified 95/95. Farm record, damaged expense, HR + salary history, finance with dates all back; change log not overwritten; newer records kept; safety backup made. | 3.4 s |
| — | A, on the staging project | staging | **Not done yet**: staging project not created. | — |
| — | B, managed export | `restore-drill` database | **Not done yet**: export not switched on. | — |
