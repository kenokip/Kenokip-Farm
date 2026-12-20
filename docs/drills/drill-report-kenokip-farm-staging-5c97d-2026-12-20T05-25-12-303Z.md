# Restore drill — kenokip-farm-staging-5c97d

- Started: 2026-12-20T05:24:11.053Z
- Finished: 2026-12-20T05:25:12.303Z
- Disaster: every backed-up record deleted
- Result: **PASSED**

## Log

```
1. Collections before: expenses 30, farms 1, incomes 30, meta 3
PASS 2. Backup backups/2026-12-20_1797744266181_staging-drill.json.gz: 63 records in 3 collections, read back and verified (11.2 s)
3. Disaster: deleted 30 expenses, 30 incomes; farm record and settings record meta/farmProfile overwritten.
PASS 4a. Preview: file fingerprint d4b776c67e18 verified; 4 collections listed; nothing written
PASS 4b. Restore: complete, 62/62 records and sub-records read back and matched (22.7 s); safety backup backups/2026-12-20_1797744297086_before-restore.json.gz
     ok     expenses 30/30
     ok     farm 1/1
     ok     incomes 30/30
     ok     meta 1/1
PASS 5a. Every collection has the same number of records as before the disaster
PASS 5b. Farm record exactly as before
PASS 5c. Damaged settings record meta/farmProfile put back
DRILL PASSED in 61.3 s.
```

## Data

```json
{
  "project": "kenokip-farm-staging-5c97d",
  "startedAt": "2026-12-20T05:24:11.053Z",
  "mode": "wipe",
  "checks": [
    {
      "ok": true,
      "name": "2. Backup backups/2026-12-20_1797744266181_staging-drill.json.gz: 63 records in 3 collections, read back and verified (11.2 s)"
    },
    {
      "ok": true,
      "name": "4a. Preview: file fingerprint d4b776c67e18 verified; 4 collections listed; nothing written"
    },
    {
      "ok": true,
      "name": "4b. Restore: complete, 62/62 records and sub-records read back and matched (22.7 s); safety backup backups/2026-12-20_1797744297086_before-restore.json.gz"
    },
    {
      "ok": true,
      "name": "5a. Every collection has the same number of records as before the disaster"
    },
    {
      "ok": true,
      "name": "5b. Farm record exactly as before"
    },
    {
      "ok": true,
      "name": "5c. Damaged settings record meta/farmProfile put back"
    }
  ],
  "backup": {
    "name": "backups/2026-12-20_1797744266181_staging-drill.json.gz",
    "docs": 63,
    "collections": 3,
    "errors": [],
    "verified": true,
    "seconds": 11.158
  },
  "restore": {
    "status": "complete",
    "verified": "62/62",
    "failedParts": [],
    "safetyBackup": "backups/2026-12-20_1797744297086_before-restore.json.gz",
    "seconds": 22.653,
    "parts": [
      {
        "part": "expenses",
        "status": "ok",
        "checked": 30,
        "ok": 30,
        "problems": []
      },
      {
        "part": "farm",
        "status": "ok",
        "checked": 1,
        "ok": 1,
        "problems": []
      },
      {
        "part": "incomes",
        "status": "ok",
        "checked": 30,
        "ok": 30,
        "problems": []
      },
      {
        "part": "meta",
        "status": "ok",
        "checked": 1,
        "ok": 1,
        "problems": []
      }
    ]
  },
  "finishedAt": "2026-12-20T05:25:12.303Z",
  "seconds": 61.25,
  "ok": true
}
```
