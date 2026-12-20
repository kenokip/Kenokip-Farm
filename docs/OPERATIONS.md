# Running Kenokip Farm — operations guide

How to put changes live, who can do what, how your data is protected, and what
to do when something goes wrong. For the full list of what was reviewed and
changed, see [AUDIT.md](AUDIT.md).

## 1. Putting an update live

Do these in order. Steps 2–3 need a computer with the Firebase CLI
(`npm install -g firebase-tools`, then `firebase login`).

1. **Merge** the change into `main` on GitHub. The web app (Netlify) updates
   itself from `main` within a minute or two.
2. **Deploy the backend and the security rules:**
   ```bash
   git checkout main && git pull
   (cd functions && npm install)
   firebase deploy --only firestore,storage,functions
   ```
   Rules and functions must go out together with the app: new pages rely on
   new rules (staff records, money records) and new functions (notifications,
   the money move).
3. **Ask the team to refresh** — or Team → *Push update to everyone*. The
   offline cache version in `sw.js` is raised with every change, so installed
   copies pick it up.
4. **One-time, after the December 2026 update:** Settings → Backup & data →
   **Move money records now** (farm owner only). See section 3.
5. **One-time:** Firebase console → Authentication → Settings → User actions →
   untick **Enable create (sign-up)**. Only accounts the administrator creates
   should exist. (The app and rules already refuse logins without a team role;
   this closes the door completely.)

## 2. Who can do what

Roles are set in Team → Manage team. "Own" means records that person entered.

| Area | Owner (administrator) | Co-administrator | Financial Staff | Supervisor | Farmhand | Vet | Technician |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Poultry, livestock, crops, feed, production | ✅ | ✅ | — | ✅ | ✅ | — | — |
| Animal health | ✅ | ✅ | — | ✅ | — | ✅ | — |
| Breeding, inventory | ✅ | ✅ | — | ✅ | ✅ | ✅ | — |
| Income, expenses, suppliers, reports, invoices | ✅ | ✅ | ✅ | suppliers only; own sales/costs | own sales/costs | — | — |
| Finance portal & M-Pesa | ✅ | view & record | view & record | — | — | — | — |
| Sending money (M-Pesa, bank, salaries) | ✅ | — | — | — | — | — | — |
| Payroll | ✅ | if allowed in Settings | if allowed in Settings | own payslips | own payslips | own payslips | own payslips |
| Attendance | mark anyone | mark anyone | check in | mark anyone | check in | check in | check in |
| Duties | assign, see all | assign, see all | own | assign, see all | own | own | own |
| Leave | decide, see all | decide, see all | own | own | own | own | own |
| Performance reviews | write, see all | write, see all | own if shared | own if shared | own if shared | own if shared | own if shared |
| HR details | edit all | edit all | own (read) | own (read) | own (read) | own (read) | own (read) |
| Sensors | configure | configure | — | view | view | view | configure |
| Team accounts, roles, backups | ✅ | accounts | — | — | — | — | — |
| Farm settings (prices, currencies, alerts…) | ✅ | ✅ | categories only | categories only | categories only | categories only | categories only |
| Language and display currency | farm default | farm default | own phone | own phone | own phone | own phone | own phone |
| Record photos | all | all | expense | expense, health, animal | expense, animal | health, animal | — |
| Deleting records (to Trash) | ✅ | ✅ | per Security settings, up to 5 a save | per Security settings, up to 5 a save | per Security settings, up to 5 a save | per Security settings, up to 5 a save | per Security settings, up to 5 a save |

Every row is enforced twice: the app hides what a role can't use, and the
database rules (`firestore.rules`, `storage.rules`) refuse it even if someone
tries directly. The rules are tested automatically (see section 6).

Staff can only delete records the way the app does it: moved to Trash, a few
at a time, and only if Settings → Security → "Who can delete" includes them.
A phone (or a script) that tries to wipe a whole list is refused by the
database.

## 3. How your data is kept safe

**Saving.** Each change is merged into the latest copy in the cloud, record by
record, so two people (or an offline phone coming back online) never wipe out
each other's work. Changes made offline are kept on the device — even if the
app is closed — and sent when the connection returns. If the database refuses
a change (wrong role), the app says so and keeps it on that device.

**Money records.** After the one-time move (section 1, step 4), income and
expenses live in protected storage: the owner, co-administrator and Financial
Staff see all of them; supervisors and farmhands see only the sales and costs
they recorded. The move makes a full backup first and can be pressed twice
safely.

**Staff records.** Attendance, leave, duties, reviews and HR details are kept
in their own protected storage, never in the shared farm record.

**Backups.** A compressed backup is made every Sunday night and whenever you
press *Back up now* (Settings → Backup & data). It holds every record: the
farm record, money, the Finance portal ledger, payroll and salary history,
staff records (attendance, leave, duties, reviews, HR details), the team
list, messages and the logs. Three things are left out on purpose: passwords,
PINs and authenticator secrets; dates of birth (behind the Birthday PIN); and
raw sensor readings. The newest 26 are kept (about six months). You can also
have the weekly backup emailed to you.

If any part can't be copied, the backup is marked **Incomplete** in the list
(with what's missing), the email copy says so, and the audit log records it.
Backups made before December 2026 are marked **Partial (older)**: they hold
the farm record, money and payroll only.

**Restore** in the app puts back the farm record (animals, eggs, feed,
health, crops, inventory…). The other records stay in the backup file so they
can be recovered if ever needed.

**Point-in-time recovery** (once turned on, see [ARCHITECTURE-REVIEW.md](ARCHITECTURE-REVIEW.md)
section 11): Google keeps the whole database's history for 7 days, so it can be
read as it was at any minute in that time.

**Trash.** Deleted records can be restored for 30 days (Settings → Trash).

**Change log.** Every change to the farm record, money records, HR details
and reviews is recorded by the server in Team → Activity log (marked
"server"): who made it, what changed (for example "eggs +1, 1 changed, −2"),
and a copy of up to 25 records that were removed or changed. Unlike the
lines the app writes itself, these can't be skipped by an old or modified
app, and nobody can edit or delete them. Saves that change nothing are not
logged.

**Archives.** Finished years can be archived to keep the farm record small;
they can be downloaded or put back at any time.

## 4. When something goes wrong

| Problem | What to do |
| --- | --- |
| Payments say "Payments are paused: the webhook secret … is not set" | The `MPESA_WEBHOOK_SECRET` (or `INTASEND_WEBHOOK_SECRET`) function secret is missing. Set it and redeploy functions — see [SETUP-SECURITY.md](setup/SETUP-SECURITY.md). Callbacks are refused while it's missing, so nobody can post a fake payment. |
| A record is missing | Check **Trash** first (30 days). If it isn't there, open Settings → Backup & data → *Show saved backups*, **Download** the most recent backup from before it went missing and look for it; **Restore** replaces everything with that backup, so download first. |
| Someone's phone shows old data or "Not saved to the cloud" | Ask them to refresh the app (or reinstall it). An old version can't save money records after the move, by design. |
| A phone was lost or someone left | Team → their row → **Sign out everywhere**, then disable or delete the account. |
| The money move failed half-way | Nothing is removed until every record has been copied and checked; press the button again. If in doubt, restore the backup named `before-money-move`. |
| "Payment required" / "Can't verify your installation" | Only on farms installed through Installation Orders — see [HOW-TO-SELL-INSTALLATIONS.md](guides/HOW-TO-SELL-INSTALLATIONS.md). |
| Emails not arriving | The *Email delivery* card (Team page) → **Send me a test email** shows the real result from Gmail; if it fails, check the Gmail address and app-password secrets. The app never claims an email was sent unless Gmail accepted it. |
| Farm record getting large | Settings → Backup & data shows the size; archive finished years when it passes 60 %. |

## 5. Things that need setting up outside the app

| What | Where |
| --- | --- |
| M-Pesa Till and Paybill keys | [SETUP-MPESA.md](setup/SETUP-MPESA.md), [SETUP-B2C.md](setup/SETUP-B2C.md) |
| Bank payouts (IntaSend) | IntaSend secrets in Secret Manager |
| Email (Gmail) | Gmail address and app password as function secrets |
| Phone alerts | Web push key — [SETUP-PUSH.md](setup/SETUP-PUSH.md) |
| SMS / WhatsApp / calls | Africa's Talking — [HOW-TO-ORDER-NOTIFICATIONS.md](guides/HOW-TO-ORDER-NOTIFICATIONS.md) |
| Sensor boxes | [SETUP-SENSORS.md](setup/SETUP-SENSORS.md) |
| App Check and API key restriction | [APP-CHECK-AND-API-KEY.md](APP-CHECK-AND-API-KEY.md) |
| Point-in-time recovery, daily export bucket | [RECOVERY.md](RECOVERY.md) |
| 2-step sign-in | [MFA.md](MFA.md) |
| Test copy (staging) | [SETUP-STAGING.md](setup/SETUP-STAGING.md) |
| Receipt signing | [SETUP-RECEIPTS.md](setup/SETUP-RECEIPTS.md) |

Secrets are set with `firebase functions:secrets:set NAME` and are never
stored in the code.

**Voice calls (Africa's Talking).** The voice callback now refuses callers
without the webhook secret, like the payment webhooks. If you use voice
calls, the callback URL in Africa's Talking must end with
`?key=<the MPESA_WEBHOOK_SECRET value>`; if you don't, nothing to do.

**App Check and the API key.** Step-by-step setup, the monitoring period and
the enforcement plan are in [APP-CHECK-AND-API-KEY.md](APP-CHECK-AND-API-KEY.md).
Nothing is ever blocked until you press *Enforce* (Firestore, Storage) or set
`ENFORCE_APP_CHECK=true` (functions), and each has a one-step undo.

**Backups, exports and restores.** See [RECOVERY.md](RECOVERY.md): turning on
point-in-time recovery, the daily export bucket, *Restore everything*, the
morning backup health check, and the restore drill.

**2-step sign-in.** See [MFA.md](MFA.md): who it covers, the rollout plan, and
how to get back in after losing a phone.

**Security headers.** `netlify.toml` tells browsers to refuse framing by
other sites, to use HTTPS only, and which outside addresses the pages may
load from. That last list is in *report-only* mode: nothing is blocked, the
browser console only warns. After a few weeks with no warnings, rename
`Content-Security-Policy-Report-Only` to `Content-Security-Policy` to
enforce it.

## 6. Checking changes before they go live

The `tests/` folder holds about 580 automated checks: saving and offline
behaviour, every main feature, all pages on phone/tablet/laptop, and the
security rules in the official Firebase emulator. See
[tests/README.md](../tests/README.md):

```bash
cd tests && npm install && npx playwright install chromium
npm test            # app checks
npm run test:all    # also security rules and backend (needs Java)
```

The same checks run on GitHub automatically on every push and pull request
(`.github/workflows/tests.yml`); a red cross on a pull request means don't
merge yet. To try a change on real screens without touching the real farm,
use the test copy — [SETUP-STAGING.md](setup/SETUP-STAGING.md).
