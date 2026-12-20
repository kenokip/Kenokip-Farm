# Automated checks

Run these after any change to make sure nothing that worked before has broken.

| Suite | What it checks |
| --- | --- |
| `unit/merge.test.js` | The merge used when saving: two devices, offline phones, counters, deletions (10 cases) |
| `unit/webhooks.test.js` | Payment and voice webhooks refuse callers when the secret is missing or wrong, and accept the right one |
| `unit/audit.test.js` | The server change log: who changed what, copies of removed records, mass deletes, no entry for empty saves |
| `e2e/saving*.test.js` | Saving never overwrites someone else's work; offline edits survive closing the app |
| `e2e/features.test.js` | Inventory, health, breeding, custom animal types, feed, dashboard, phone menu |
| `e2e/animals.test.js` | Individual animal register, profiles, weights, matings, births, sales, milk use |
| `e2e/money-move.test.js` | Moving income/expenses to protected storage; Trash; a farmhand's restricted view |
| `e2e/business.test.js` | Suppliers, credit sales and purchases, payments, invoices, balances |
| `e2e/employees.test.js` | Attendance, leave, duties and reviews as owner and as farmhand |
| `e2e/reports.test.js` | Management summaries and their Excel downloads |
| `e2e/staff-settings.test.js` | Staff can't change farm settings except categories; language and currency are per phone for staff |
| `e2e/devices.test.js` | Every page at phone, tablet and laptop width, as owner and farmhand: no script errors, nothing wider than the screen |
| `rules/*.test.mjs` | Firestore and Storage security rules, the money move, HR notifications, the backup (every collection included, secrets left out), settings and photo permissions by role, and the staff delete/Trash and mass-delete limits, in the official Firebase emulator |

The end-to-end tests run the real app in a headless browser. Firebase is replaced
by a small stand-in (`e2e/fake-firebase.js`) loaded with made-up sample data
(`e2e/seed.js`), so they never touch your real farm records.

## Running

```bash
cd tests
npm ci                            # exactly the versions in package-lock.json
npx playwright install chromium   # first time only

npm test              # unit + end-to-end (about 5 minutes)
```

To also run the security-rule and backend tests (needs Java 11+):

```bash
(cd ../functions && npm ci)     # the backend tests load the real functions code
npm run test:all
```

`npm test` serves the app itself on port 8765. Screenshots from the runs are
saved in `e2e/out/` (not committed).
