# Employee directory and contact management (L1) — report

December 2026. Branch `claude/poultry-repo-review-4mngt6`. **Not deployed.**
Staging comes first, then production only after the owner approves.

## 1. The employee module before this change

| Area | What was there | Problem |
| --- | --- | --- |
| Directory (`users/{uid}`) | Name, sign-in email, role, job title, gender, About, photo. The whole team can read it. Only server functions can write it. | No search or filters. No departments, supervisors, work phone or employee ID. |
| HR record (`staffProfiles/{uid}`) | Department (free text), start date, contract, leave days, **emergency contact**, **HR notes**. | The employee could read their own record, which included **HR notes**. The owner's app wrote it directly from the browser, so nothing recorded who changed what. |
| Removing someone (`deleteStaffAccount`) | Deleted the sign-in and the `users` document **permanently**. | Broke links from payroll, attendance and messages, and lost the person's history. |
| Payroll (`payrollEmployees`) | Its own employee ID (`KF-EMP-###`) from the shared counter. | A staff member could get **two different IDs**: one from the account and one from payroll. |
| Profile photos | The bucket name was hard-coded to production. | Photo uploads failed on the test copy. |
| Rules | `staffProfiles` could be written by HR straight from the browser. | No server check on what HR wrote, and no history. |

Kept as they were:
- sign-in, roles and claims (`role`, `jobTitle`);
- 2-step sign-in and step-up checks;
- recruitment (job openings and applicants, in `jobs`);
- payroll, payslips, attendance, leave, duties and reviews;
- messages, birthdays (still behind the Birthday PIN) and congratulations.

## 2. Changes implemented

**Employee profiles.** A profile is built from four parts, and each part has its own readers:

| Part | Where | Who reads it |
| --- | --- | --- |
| Work card: name, photo, employee ID, job title, department, work area, supervisor, work phone, work email | `users/{uid}` | The whole team |
| Employment record: status, start date, last working day, contract, leave days | `staffProfiles/{uid}` | HR, the person, and the people who lead them |
| Private contact: personal phone and email; emergency contact name, phone and relationship | `staffPrivate/{uid}` | **HR and the person only** |
| HR notes | `staffConfidential/{uid}` | **HR only**, not even the person |

- "HR" means the owner (Administrator) and Co-Administrators. The app has no separate HR job title (see section 8).
- Employment statuses are Active, On probation, On leave, Suspended and Left the farm.
- **Suspended** or **Left** switches off the person's sign-in. It asks HR to confirm who they are, and it ends the person's open sessions.
- **Nothing is deleted.** Payroll, payslips, attendance, messages and history all stay. HR can reopen the account from the profile.
- **Manage team → "Mark as left"** replaces the permanent delete. It does the same as setting the status to Left.
- **One employee ID per person:**
  - a new account takes the ID from a payroll record with the same email (and links that record);
  - a payroll record for someone who has an account uses that account's ID;
  - otherwise a new ID comes from the same counter as before.

**Contacts.**
- Each person can update their own work phone, personal contacts and emergency contact under *Directory → My phone & emergency contact*.
- HR can edit all of them.
- Work contacts appear on the directory cards as Call, WhatsApp (a 07… number becomes 2547…), Email and Message.
- Private and emergency contacts never appear on a card. They only show inside the profile, and only for HR and the person.

**Directory.**
- Search by name or employee ID.
- Filters: department, work area, job title, and (HR only) employment status. Status defaults to the current team. "Left" and "Everyone, including former" show people who left; they are kept, not deleted.
- Tap a person to see their profile.
- Works on phones: checked at 390 px wide, with no sideways scrolling.

**Departments.**
- *Directory → Departments & reporting* (HR only). HR can rename, add and retire departments, choose each one's head, and place one department inside another.
- The ten suggested departments are filled in once, as a starting point. They can all be changed.
- A department that still has people cannot be removed; it is retired instead.
- The old free-text departments are matched to these, or added as new ones.

**Supervisors.**
- Each person can have a supervisor. The app refuses loops, people who have left, and someone supervising themselves.
- A person's supervisor and their department head can see that person's employment record. They can also change the person's work area, and that change goes into the history too.
- Leads **cannot** see private contacts, HR notes or pay.

**History.**
- Every change records who made it, when, the old and new values, and an optional reason. This covers name, job title, department, work area, supervisor, work phone and email, status, dates, contract and leave days.
- Changes to private contacts and HR notes are recorded as "changed" only, without the values, and marked HR-only.
- Each change is also written to the existing audit log (`employee-profile-updated`, `employee-status-changed`, `departments-changed`, `team-member-removed`).

**Setting up existing data.**
- When the owner or a co-administrator first opens the Directory or Manage team after the update, the app runs the one-time server step `migrateStaffDirectory`. Running it again is safe.
- It:
  - adds the departments;
  - moves emergency contacts and HR notes out of `staffProfiles` into their protected places;
  - matches free-text departments;
  - gives everyone an employee ID, reusing their payroll ID if they have one;
  - sets who leads whom.
- Nothing is deleted except the two moved fields, and only after their new copy is written.

## 3. Firestore changes

| Collection or document | New or changed | Written by |
| --- | --- | --- |
| `users/{uid}` | New fields: `employeeNo`, `department` (a department id), `sector`, `supervisorUid`, `workPhone`, `workEmail`, `inactive`, `leftAtMs` | Server functions only (as before) |
| `staffProfiles/{uid}` | New fields: `employmentStatus`, `endDate`, `leadUids`, `departmentName`. `emergency*` and `notes` move out. | **Now server functions only** (before: HR from the browser) |
| `staffPrivate/{uid}` | New | Server functions only |
| `staffConfidential/{uid}` | New | Server functions only |
| `staffHistory/{id}` | New | Server functions only |
| `meta/departments` | New: `{list:[{id, name, headUid, parentId, active}]}` | `saveDepartments` |
| `meta/staffDirectory` | New: setup marker `{version:1}` | `migrateStaffDirectory` |
| `payrollEmployees/{id}` | `uid` is filled in when a new account is linked by email. `employeeNo` comes from the account when there is one. | Server (as before) |

**New server functions (5, total 159):**
- `saveEmployeeProfile`
- `updateMyContacts`
- `updateOperationalInfo`
- `saveDepartments`
- `migrateStaffDirectory`

**Changed server functions:**
- `createStaffAccount`: one employee ID, payroll link.
- `deleteStaffAccount`: now marks the person as left; nothing is deleted.
- `savePayrollEmployee`: uses the account's employee ID.
- The profile-photo bucket now comes from the project, so photos work on the test copy.

**Backups and restore:**
- The new collections are included automatically, like every top-level collection.
- The restore screen names them: *Employment records*, *Private & emergency contacts*, *HR notes* and *Employee profile history*.
- The backup and restore tests check that emergency contacts, history and departments come back.

## 4. Security and permissions

Every rule below is enforced in `firestore.rules` and in the server functions. The app's screens only follow them.

- **Rules were tightened, not loosened.**
  - `staffProfiles` writes from the browser are now refused for everyone, including the owner.
  - Reading it is limited to HR, the person, and people listed in its `leadUids`. Only the server sets that list.
  - The new collections are all read-limited and server-written.
- **Emergency contacts** (`staffPrivate`): HR and the person only. Other employees are refused, and so are supervisors and department heads (rules test).
- **HR notes** (`staffConfidential`): HR only, not even the person (rules test).
- **History**: the person reads only their own entries that are *not* marked confidential. The app's query asks for exactly that, and the rules refuse any wider query (rules test).
- **No unrestricted queries.**
  - An employee's app asks for its own employment record, plus the ones where it appears in `leadUids`.
  - It never asks for `staffPrivate` or `staffConfidential` as a collection.
  - The rules would refuse an unrestricted query anyway (rules tests and an end-to-end check).
- **Payroll** is unchanged and still separately protected:
  - `payrollEmployees` and payslips are readable by the owner, by co-administrators the owner allows (`payrollManage`), and by each person for their own payslip if allowed.
  - Nothing about pay is copied into the directory or the employment record.
- **Server checks:**
  - Only HR can edit profiles or departments.
  - A co-administrator cannot edit the owner.
  - Nobody can change their own status.
  - The owner's status cannot be changed.
  - Departments must exist and be in use.
  - Supervisors must be current staff, with no loops.
  - Field lengths and the date format are checked.
  - Suspending someone or marking them as left needs a step-up check.
  - The existing session limit and 2-step sign-in gate cover every new function.
- **Roles and sign-in are unchanged.** Changing someone's role is still done in Manage team.

## 5. Test results

Full run: `cd tests && node run-all.js --rules`. **821 checks, all pass** (677 before this change).

| Suite | Checks | Covers |
| --- | --- | --- |
| Unit: `unit/staffdir.test.js` (new) | 55 | Creating and editing profiles, history entries, validation, supervisor loops, permissions, department head as lead, work-area change, own contacts, deactivating and reactivating with step-up, linking accounts to payroll and refusing duplicate emails, "Mark as left" keeps records, payroll using the directory ID, migration and running it twice |
| Rules: `rules/staffdir.test.mjs` (new) | 32 | Who can read each new collection (owner, co-admin, supervisor, department head, the person, a colleague), browser writes refused, no unrestricted queries |
| Rules: `hr.test.mjs`, `backup.test.mjs`, `restore.test.mjs` (updated) | in the 328 emulator checks | The owner can no longer write `staffProfiles` directly. The new collections are backed up. Emergency contacts, history and departments are restored. |
| End-to-end: `e2e/directory.test.js` (new) | 49 | Search by name and ID, all four filters, contact links, departments card, profile views for HR / employee / supervisor, edit form (department, supervisor, status, emergency phone), own status locked, departments form, own contacts, work-area change, 390 px phone with no sideways scroll, "Mark as left" wording |
| End-to-end: `e2e/employees.test.js` (updated) | 17 | The HR edit now goes through the server function. Leave, duties, reviews and attendance still work. |

How the requested tests map to these checks:

| # | Requested test | Where |
| --- | --- | --- |
| 1 | Create profile | unit: new account gets ID, status and payroll link |
| 2 | Edit | unit and e2e |
| 3 | Deactivate | unit: suspended or left disables sign-in, reactivates, step-up; e2e: Mark as left |
| 4 | Search and filter | e2e |
| 5 | Department assignment | unit and e2e |
| 6 | Supervisor assignment | unit (incl. loops) and e2e |
| 7 | Access restrictions | rules, unit and e2e |
| 8 | Emergency contact privacy | rules and e2e |
| 9 | Payroll privacy | existing payroll rules tests still pass; e2e: no pay on profiles |
| 10 | Mobile | e2e at 390 px |
| 11 | Audit logging | unit: audit log entries and history |
| 12 | Backup and restore | rules: `backup.test.mjs`, `restore.test.mjs` |

All tests use made-up people. No real employee or financial data was used.

## 6. Staging verification

**Not done yet.** It needs the owner to deploy to the test copy (`kenokip-farm-staging-5c97d`). Steps:

1. Deploy, from the project folder on your computer:
   ```
   git pull
   firebase deploy --project kenokip-farm-staging-5c97d --only firestore,storage
   firebase deploy --project kenokip-farm-staging-5c97d --only functions
   node tools/check-deployed.js --project kenokip-farm-staging-5c97d
   ```
   The last command should say **159** functions, MATCH.
2. Update the test web address: `git push origin origin/claude/poultry-repo-review-4mngt6:refs/heads/staging`.
3. Make two or three **made-up** staff accounts on the test copy (Manage team). Open **Directory**. The departments should appear by themselves (the one-time setup).
4. Check:
   - **Edit someone.** Set their department, supervisor and an emergency contact; the history lists each change.
   - **Search and filters.** Search by ID, and try each filter.
   - **Sign in as the employee.** You can't see the other person's emergency contact or edit buttons.
   - **Sign in as the supervisor.** You see the employment record of the person you lead, but not their emergency contact.
   - **Mark someone as left.** They can't sign in. They still appear under Status → Left, and payroll still has them.
   - **Backups.** Run a backup; it lists the new parts.

## 7. Deployment status

| Where | Status |
| --- | --- |
| Code | Committed and pushed to `claude/poultry-repo-review-4mngt6` |
| Test copy (staging) | Not deployed with this change (needs the steps in section 6) |
| Production (`kenokip-farm`) | **Not deployed.** Waiting for staging verification and your approval. |

The production deploy order is **rules → functions → website**. After the first owner sign-in, the one-time setup moves the existing emergency contacts and notes. Until the new rules are live, the old ones still let employees read their own `staffProfiles` notes. Deploying the rules first and then opening the Directory as the owner closes that.

## 8. Outstanding owner actions

1. Deploy to the test copy and do the checks in section 6. Tell me what you see.
2. Approve the production deploy. I'll give you the exact commands, in the order rules, functions, website.
3. After going live, open **Directory** once as the owner so the one-time setup runs. Then check *Departments & reporting* and rename or retire departments to match the farm.
4. Fill in supervisors, work phones and emergency contacts. Staff can add their own under *My phone & emergency contact*.
5. Decide whether you want a separate **HR** or **finance** person who is not a co-administrator. Today HR means the owner plus co-administrators, and payroll access is set in *Settings → Permissions* (`payrollManage`). A dedicated HR role would need a new role claim, so it's left for a later phase.
6. Still open from before: the test-copy setup (sign-in domain, Netlify branch, owner account) and the sign-in security drill (`docs/drills/AUTH-DRILL.md`).

Known limits:
- The directory lists team members with an app account. Payroll-only workers (no sign-in) stay in Payroll and don't get a directory card.
- The sign-in email on a work card is visible to the team, as it was before. A separate work email can be set and is shown in its place.
