# Kenokip Farm — Platform audit

Audit of the code on `main` at commit `4672161` (2 December 2026), done before
the next round of work. It lists what works, what is missing, what needs
improving and what should be left alone, ranked by risk. The **Progress**
section at the end is updated as each phase finishes.

## 1. Architecture at a glance

| Part | What it is |
| --- | --- |
| Web app | Plain HTML/CSS/JavaScript, no build step. `app.js` (≈17,100 lines, 1.3 MB) holds every page; `styles.css` (≈1,900 lines). Installable PWA with an offline cache (`sw.js`). Hosted on Netlify. |
| Data | Firebase Auth + Cloud Firestore. **All day-to-day farm records live in one document**, `farms/kenokip` (flock, eggs, feed, health, livestock, crops, customers, income, expenses, inventory, settings). Money ledger (`finance/kenokip`), payroll, payslips, jobs, applications, messages, notifications, sensors, audit log and backups each have their own collections. |
| Backend | 32 Firebase Cloud Functions files, 136 endpoints (`functions/`): M-Pesa (Daraja), IntaSend payouts, roles and accounts, finance approvals, payroll, careers, contact, email (Gmail SMTP), push, sensors, backups, archives. |
| Public site | `about.html` (founder and farm story), careers and contact inside the app for guests, `order.html` for installation orders. |

## 2. What works well — keep it

- **Server-side money handling.** The finance ledger, payroll, payslips and
  M-Pesa can only be written by Cloud Functions; Firestore rules block direct
  writes. Payouts need a PIN; finance figures need an authenticator code.
- **Public endpoints are hardened.** Job applications, contact messages and
  password reset have spam checks, rate limits per connection, size and type
  limits on CV uploads, and password reset never reveals whether an email has
  an account.
- **Webhooks are verified** (M-Pesa callbacks check a shared secret; sensor
  boxes use a per-device key).
- **Audit log, backups and archives** exist: weekly gzip backups to storage,
  manual backup, yearly archives, a farm-record size meter in Settings.
- **Role-based pages** (`sectionAllowed`) with matching per-field write rules
  for employees in `firestore.rules`.
- **Payroll v2**: approvals, PDF payslips, payslip emails, self-service pay page.
- **Careers & contact**: job posts, applications with CV, inbox, replies.
- **Notifications centre** with read/unread, push alerts, announcements.
- **Lazy-loaded heavy tools**: the PDF (jsPDF) and Excel (SheetJS) libraries
  only download when someone exports.

## 3. Problems found, by severity

### Critical

| # | Problem | Effect | Fix |
| --- | --- | --- | --- |
| C1 | **Saving overwrites the whole farm record** with the copy on that device (`scheduleSave` → `set(state)`). | Two people working at once, or a phone that was offline, can silently erase each other's entries (eggs, expenses, health records…). Separately, a farmhand's save is rejected outright when their copy is out of date in a section they may not change (e.g. health records the vet just edited) — the entry looks saved but never reaches the cloud. | Merge on save: compare with the last version received and apply only this device's changes, record by record, inside a transaction. Keep unsent changes across reloads and send them when back online. **Phase 2.** |
| C2 | **Signed-in ≠ team member.** Several rules and endpoints only check "is signed in". If public sign-up is enabled in Firebase Auth (the default), anyone can create a login with the public API key. | Such a login could: change the farm `settings` (About text, currencies, farm setup); read the team list with emails; read team-wide messages; upload or delete record photos; send messages and push alerts to the whole team; and get the farm's official signature on a fake receipt (`signReceipt`). | Require a team role (`administrator`, `coadmin`, `employee`) in the rules and in every team endpoint. Also turn off self sign-up in the Firebase console (manual step). **Phase 2.** |

### High

| # | Problem | Fix |
| --- | --- | --- |
| H1 | Every team member can read the whole farm document, including income, expenses and customer phone numbers, even when the app hides those pages from them. Rules cannot hide part of one document. | Move money and customer records out of `farms/kenokip` into documents only allowed roles can read. Needs a careful migration — **Phase 5.** |
| H2 | The farm document is capped at 1 MB by Firestore and grows every day (eggs, feed, health, trash). Yearly archiving exists but is manual. | Warn early (size meter exists); long term, move daily logs into their own collections — **Phase 5/7.** |
| H3 | Animal-type names typed by the administrator were shown without HTML escaping on the Livestock pages. | Escape them — **Phase 2.** |

### Medium

| # | Problem | Fix |
| --- | --- | --- |
| M1 | Startup screen downloads a 278 KB, 512 px icon to show it at 96 px; several photos are 200–300 KB. | Smaller copies — **Phase 2/6.** |
| M2 | `app.js` is one 1.3 MB file, so every page's code loads at start. | Splitting is a larger refactor; leave until a build step is wanted — **Phase 7 note.** |
| M3 | `voiceCallback` (team calling) answers anyone who calls its URL and lists team call extensions in the reply. | Check Africa's Talking's caller/session fields — **later.** |

## 4. Feature coverage against the target platform

| Area | Status |
| --- | --- |
| Dashboard, sector picker, permissions-aware tiles | ✅ Exists |
| Poultry: batches, eggs (graded), broken/consumed/sold eggs, brooding & hatching, feed planner | ✅ Exists |
| Dairy cattle: per-animal register, breeding, calving, calf feeding, milk log, profiles | ✅ Exists |
| Other species: herd batches, sales & losses, breeding log, production log | ✅ Exists (group level) |
| Individual animal profiles for goats, sheep, pigs, rabbits, horses and custom types | ✅ Added in Phase 4 |
| Milk sales vs home consumption vs calves | ✅ Added in Phase 4 |
| Animal health (all species), reminders, status | ✅ Exists |
| Inventory: medicines, vaccines, equipment, supplies, low stock, expiry | ✅ Exists |
| Income, expenses, finance ledger, M-Pesa, bank payouts | ✅ Exists |
| Payroll, PDF payslips, payslip email | ✅ Exists |
| Suppliers, purchases from suppliers, supplier payments | ✅ Added in Phase 5 |
| Invoices / money customers owe (credit sales) | ✅ Added in Phase 5 |
| Customers directory with purchase history | ✅ Exists |
| Team accounts, roles, configurable permissions, messages, audit log | ✅ Exists |
| Attendance, leave, assigned duties, performance | ✅ Added in Phase 5 |
| Sensors: devices, keys, readings, history, thresholds, alerts | ✅ Exists (shows "not connected" honestly) |
| Careers & recruitment, contact inbox | ✅ Exists |
| Reports with date ranges, PDF and Excel export | ✅ Exists |
| Multiple farm locations | ❌ Not supported (one farm per deployment) |

## 5. Do not change

- Section keys, record ids and field names already stored in Firestore.
- The Cloud-Function-only write path for finance, payroll and M-Pesa.
- The public-endpoint protections (rate limits, spam checks).
- The founder identity on the login and About pages.

## 6. Needs your action (cannot be done from code)

1. **Firebase console → Authentication → Settings → User actions:** turn off
   **"Enable create (sign-up)"**, so only accounts the administrator creates
   can sign in.
2. **Deploy after each phase:** `firebase deploy --only firestore,storage,functions`.
3. Email, M-Pesa, IntaSend and SMS secrets stay in Secret Manager — see `docs/setup/`.

## 7. Progress

| Phase | Status |
| --- | --- |
| 1. Audit | ✅ Done (this document) |
| 2. Critical fixes | ✅ Done — see below. **Needs deploy:** `firebase deploy --only firestore,storage,functions` |
| 3. Design system, dashboard, navigation | ✅ Done in the November redesign; new pages in phases 4–6 use the same components |
| 4. Livestock & daily operations | ✅ Done — see below |
| 5. Finance & business | ✅ Done — see below. **Needs deploy, then the owner presses “Move money records now”** |
| 6. Sensors, analytics, reports, image optimisation | ✅ Done — see below |
| 7. Testing, optimisation, documentation | ✅ Done — see below |

### Phase 2 — what changed and how it was tested

| Item | Change | Tested |
| --- | --- | --- |
| C1 | Saving now merges this device's changes into the latest cloud copy inside a transaction (record-by-record, field-by-field; running totals such as feed stock add both changes). Unsent edits survive going offline and closing the app, and are sent on reconnect. A save the database refuses is kept on the device with a clear message and no retry loop. | 10 merge unit tests; 12 end-to-end tests (two devices, offline phone, reopen after failed send, refused save) |
| C2 | Firestore and Storage rules require a team role for the farm record, team list, messages and record photos. Every Cloud Function helper that checked "signed in" now requires a team role (first-admin setup excepted). | 18 rule tests in the official Firestore + Storage emulator |
| H3 | Administrator-typed animal-type names are stripped of HTML characters. | Covered by the custom-species flow test |
| M1 | Startup and sidebar logo use a 10 KB / 55 KB copy instead of the 278 KB original. | Visual check |

Regression: the 18-step feature flow test and an error sweep over all 24 pages passed with no script errors.

### Phase 4 — what changed and how it was tested

| Item | Change |
| --- | --- |
| Animal register | Goats & sheep, pigs, rabbits, horses and the farm's own animal types can be registered one by one (dairy cattle keep their own register; ducks, turkeys, geese stay as groups). Unique tags (auto `GS-0001`, `PG-0001`… or your own; duplicates refused), photo, breed, sex, age, source, mother/sire, purchase price (→ Expenses), and fields that differ by species: goat or sheep and purpose; pen or hutch for pigs and rabbits; colour and passport number for horses. Search, filter (status, sex, kind) and sort (tag, age, newest, heaviest). Group counts ("Herd") stay available alongside. |
| Animal profile | Facts, photo upload, weight & growth chart with daily gain, health history (the health form opens pre-filled for that animal), breeding history and registered offspring, and leaving the farm (sold → Income, died, culled, transferred) with an undo that removes the linked income. |
| Breeding links | The mating form can pick registered females and males; births can register each young animal individually (own tag, linked to its mother). |
| Milk use | Each milk-log entry can record litres sold, used at home, fed to calves and spoiled (checked not to exceed litres milked), with a price per litre. Litres sold × price goes to Income under "Milk Sales" and stays in step on edit or delete. A "where it went" chart is on the milk log and Production pages. |
| Photos | Animal photos (dairy cattle included) upload to the same protected store as record photos — team members only. |

Tests: 22 end-to-end checks covering registration, duplicate tags, weights, growth, health pre-fill, mating links, individually registered twins, sale and undo, filters, horse-specific fields, milk validation, milk income and its removal. The Phase 2 sync suites, the original 18-step feature flow and an 18-page error sweep were re-run with no failures.

### Phase 5 — what changed and how it was tested

| Item | Change |
| --- | --- |
| H1 money records | Incomes and expenses move (one click by the owner, backup first) out of the shared farm record into their own protected collections. Owner, co-administrator and Financial Staff see all; supervisors and farmhands see and change only records they recorded; vets record none. Old app versions cannot write money back. Deleted money records are kept 30 days in protected storage for Trash. Backend digest, summary emails, M-Pesa income mirrors and backups use the new place. |
| Suppliers | New *Suppliers & Purchases* page: supplier directory (search, sort), profile with purchase history, total bought and what you owe; "Record purchase" from a supplier. |
| Credit & payments | Any income or expense can be paid in full, on credit, or part paid now, with a due date; later payments (method, reference) are recorded until paid off. Overpayments and impossible dates are refused. "Owed to you" / "You owe" lists on Income and Expenses; a "Still owes" column on Customers; an *Outstanding payments* card on the dashboard. |
| Invoices | Printable invoice for any income (auto-numbered `INV-YYYY-0001`), with farm details, customer, payments received and balance due; print or save as PDF. |

Not changed: customer names and phone numbers stay in the shared farm record, visible to the team, because supervisors and farmhands record sales to customers by name.

Tests: 24 emulator checks (money rules + the real move function), 16 end-to-end checks of the move (owner, Trash, farmhand device), 16 end-to-end checks of suppliers, credit, payments, invoices and balances; all earlier suites re-run with no failures.

### Phase 5 (employees) — what changed and how it was tested

| Item | Change |
| --- | --- |
| HR details | Department, start date, contract, annual leave allowance and emergency contact per person (Attendance → tap a name). Administrator and co-administrator only; each person sees their own. |
| Attendance | Daily register for supervisors and managers (Present, Late, Half day, Absent, On leave, Day off) with a date picker and month summary with attendance rate. Everyone can check themselves in (marked late after the "Work starts at" time in Farm Rules) but cannot overwrite a supervisor's mark. Approved leave counts automatically. |
| Leave | Employees request leave (annual, sick, compassionate, maternity, paternity, unpaid, other); days counted Monday–Saturday; overlaps refused. Managers approve or decline with a note, record leave for someone, see who is off and everyone's balance. Supervisors cannot see leave reasons. |
| Duties | Supervisors and managers assign duties with a due date and priority; the person marks them done with a note; overdue highlighted; filters by status and person. |
| Performance | Managers write reviews (five areas rated 1–5, strengths, improvements, goals), private by default; shared reviews can be read, acknowledged and commented on by the employee. |
| Notifications | New leave request → administrator and co-administrator; decision → employee; new duty → the person; duty done → whoever assigned it. In-app plus phone alert (functions/hr.js). |
| Dashboard | "Team today" for supervisors and managers; "My day" (check-in and duties) for everyone else. |

Tests: 32 rule checks in the Firestore emulator (privacy between staff, check-in limits, approvals, duty and review permissions), 5 trigger checks for notifications, and 16 end-to-end checks as owner and farmhand. All earlier suites re-run with no failures.

Not done: configurable permissions for these features (they follow fixed roles: managers, supervisors, everyone); payroll is not linked to attendance.

### Phase 6 — what changed and how it was tested

| Item | Change |
| --- | --- |
| Images | Startup/sidebar logo cut from 278 KB to 10–55 KB (Phase 2); 7 farm photos recompressed (the rest were already well compressed); banners, thumbnails, animal photos and staff avatars now load only when scrolled into view. Brand logo PNGs left untouched (compressing them caused visible banding) — the app already uses the WebP copies. Videos left as they are: they only download when played. |
| Sensors | Reviewed: real readings only, honest "not connected"/offline states with alerts, per-device keys, history, thresholds, and configuration limited to technicians and administrators by the rules. No changes needed. |
| Reports | New *Management summaries* on Reports for the chosen period — Livestock (count, born, sold, died, mortality), Production (eggs, losses, milk and where it went, harvests), Animal health by group, Inventory movements, Sales & money owed by customers, Money owed to suppliers, Staff (attendance, leave, duties) — each on screen and as Excel, or all together. Raw exports gained Suppliers, Owed to you, You owe, Attendance, Leave and Duties. |
| Fix | Laying rate counted every day of an unfinished month (e.g. 4% instead of ~60% on the 2nd); it now counts only days that have passed. |

Tests: 10 checks of the reports (content, Excel workbook opened and read back, single-report download); all earlier suites re-run with no failures.

### Phase 7 — final testing and documentation

| Item | Result |
| --- | --- |
| Device sweep | Every page and every tab, at phone (390 px), tablet (768 px) and laptop (1280 px) width, as owner (29 pages) and as farmhand (20 pages): 420 views, no script errors, nothing wider than the screen. |
| Permissions check | A farmhand can open exactly: dashboard, poultry, sensors, breeding, production, feed, inventory, own pay, team directory, attendance, duties, leave, performance, messages, about, careers, contact, settings, trash — no money, payroll, reports, customers, suppliers or team management. |
| Test suite in the project | `tests/` — about 200 checks (10 unit, 111 end-to-end, 79 rules/backend in the Firebase emulator), run with `npm test` / `npm run test:all`. All pass. |
| Documentation | [OPERATIONS.md](OPERATIONS.md) (going live, roles, data protection, recovery, outside setup), updated README and docs index, [tests/README.md](../tests/README.md). |

## 8. Still open

Honest list of what this work did **not** cover or could not verify:

| Item | Why / next step |
| --- | --- |
| **Not yet tested against the live Firebase project** | All tests ran against a stand-in and the official emulator with made-up data. After deploying, click through the main flows once with real data. |
| **Emails, SMS and phone alerts** | Sending code exists and reports Gmail's real answer, but delivery could not be tested from here (needs the real secrets). Use *Send me a test email* on the Team page. |
| Customer names and phone numbers | Still in the shared farm record (visible to the team), because supervisors and farmhands record sales to customers by name. Moving them needs a different sales flow. |
| H2 — farm record size | Moving money out helps; daily logs (eggs, feed, health) still grow inside one record. Archive finished years; long term, move daily logs to their own collections. |
| M2 — one 1.3 MB `app.js` | Works, but every page's code loads at start. Splitting it needs a build step. |
| M3 — team calling callback | Answers any caller to its URL; check Africa's Talking's request details before relying on calling. |
| Employee features | Who manages attendance/leave/duties follows fixed roles (not configurable in Settings); payroll does not yet use attendance or unpaid leave. |
| Multiple farm locations | Not supported — one farm per deployment ([HOW-TO-DEPLOY-FOR-A-NEW-FARM.md](guides/HOW-TO-DEPLOY-FOR-A-NEW-FARM.md)). |
| Public sign-up | Turn off in the Firebase console (manual step, see OPERATIONS.md). |
