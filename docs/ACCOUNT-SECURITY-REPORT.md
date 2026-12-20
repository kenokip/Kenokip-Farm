# Multi-factor authentication and account security — report

Kenokip Farm · branch `claude/poultry-repo-review-4mngt6` · 20 December 2026

**Status in one line:** built and tested on this branch (all automated checks
pass); **not deployed** to staging or to the live farm; 2-step sign-in is
**not active** for anyone. Next step: the staging drill
(docs/drills/AUTH-DRILL.md), then the owner's approval for the live deploy.

---

## 1. Existing authentication: what was there and what was missing

The existing Firebase Authentication setup was inspected before any change and
kept: email/password sign-in, the roles on the sign-in token (`role`,
`jobTitle`), the custom 2-step sign-in from Phase 2B (authenticator app,
recovery codes, owner policy switch, enforced in the app, database rules, file
rules and every backend function), the inactivity sign-out, "Sign out
everywhere", the Finance portal PIN and lock, the Payout PIN with its shared
3-strike lock, the server-side password reset (rate-limited, the same answer
whether or not the email exists), the access log and the owner-only
protections against co-administrators.

Role checks were found **on the server** for every area asked about: farm
settings, employees, payroll and pay, money (incomes/expenses, payouts, card
payments), backup and restore, security settings, permissions, recruitment
and sensors (database rules hardened in P1, callable functions check the role
or permission themselves). Hiding buttons is not what protects them.

Gaps found and fixed in this work:

| # | Gap | Risk | Fix |
| --- | --- | --- | --- |
| 1 | Removing your **own** authenticator needed no code | An open session could remove the second factor | Needs the current code (step-up) |
| 2 | An existing authenticator could be **replaced** without a code by people not covered by the policy | A password thief could enrol their own phone, then approve payments | Replacing needs the current code |
| 3 | The owner resetting someone's authenticator was not recorded | No trail | Security event + email to the person |
| 4 | Setting a **Payout PIN** or Finance PIN needed only an open session | Someone at an unlocked phone could set a PIN and send money | Needs the code or a fresh password |
| 5 | No fresh proof for role, permission, payroll, backup, security or payment setting changes | Same | Step-up on all of them (list in docs/MFA.md §1b) |
| 6 | No record of wrong passwords, wrong codes or new devices | Attacks unseen | Security events + emails |
| 7 | The sign-in screen could show Firebase's raw error text | Could reveal whether an email has an account | One message for "no account" and "wrong password" |
| 8 | No maximum session age on the server | A stolen session token lasts indefinitely | 12 hours for owner, co-admins, Financial Staff (functions, rules, app) |
| 9 | Account passwords could be 6 characters | Weak passwords | 8 minimum (app and functions) |
| 10 | The change log (`auditLog`) also accepts lines written by the app (`source:'app'`) | A dashboard built on it could show invented entries | The new security view reads only `accountEvents`, which only functions can write |
| 11 | No one-step response to a compromised staff account | Slow, error-prone | **Lock account** |

## 2. MFA implementation

**Factor:** TOTP authenticator app (Google Authenticator, Microsoft
Authenticator, 1Password…), the Phase 2B design. Firebase's own
Identity Platform MFA is not used: the app's Firebase library (compat 10.14.1)
lacks its TOTP factor, and SMS codes are weaker and cost money. The policy can
later move to Identity Platform without changing who is covered.

- **Who:** the owner's switch (*Nobody / Owner only / Owner and
  co-administrators / Everyone who handles money*). Target agreed:
  **Owner and co-administrators**; Financial Staff optional later. It needs the
  owner's current code to change, so the owner can't lock themselves out.
- **Enrolment:** a covered person without an app is walked through setting it
  up right after their password (QR code + key), then shown 8 one-time
  recovery codes. Set-up is recorded (*Authenticator set up*).
- **Sign-in:** after the password, the code screen; until the code is right,
  the database rules, file rules and functions refuse everything (unchanged
  from Phase 2B). Each wrong code is recorded; 5 in a row lock code entry for
  15 minutes and email the person and the owner.
- **Lost factor:** a recovery code (works once, recorded, emailed), or the
  owner resets the authenticator (needs the owner's code, recorded, emailed),
  or, for the owner with nothing left, `tools/reset-mfa.js` from the owner's
  own Google-authenticated computer. **No master password or universal
  bypass exists**: every path needs the owner's code, the owner's Google
  Cloud access, or a recovery code the person kept.
- **Unauthorised disabling:** the policy needs the owner's code; removing or
  replacing an authenticator needs that person's current code; resetting
  someone else's is owner-only and needs the owner's code; co-administrators
  cannot touch the owner's account; recovery codes can't be used to confirm
  actions (only to sign in).
- **Review:** Settings → Team security shows each person's 2-step state (*On*,
  *Required — not set up*, *Not used*) and the events.

**Confirming sensitive actions (step-up)** — new, in `functions/accountsec.js`:
the function refuses with a "step-up" answer until the person gives their
current authenticator code (or, without an app, re-enters the password if
they signed in more than 15 minutes ago). The app shows *Confirm it's you* and
retries the same request. 5-minute grace, bound to that one sign-in.

**Session security:** inactivity sign-out (unchanged, owner-configurable);
new 12-hour maximum for owner, co-administrators and Financial Staff in the
functions (`mfaGate.js`), the rules (`sessionFresh()`) and the app; "Sign out
everywhere" and Lock account end sessions at once.

**Login monitoring:** wrong passwords reported by the app (anyone can report,
so: same answer for every email, 40 reports an hour per address, counters
stored under a hash, never a lockout); events at 5/10/25/50 a day per team
account, email at 10. New devices (an anonymous random id kept on the device,
stored hashed) are recorded, and emailed for money accounts. **Nothing is ever
locked by wrong passwords**, so a mistyping employee is never locked out;
Firebase's own protection slows bulk guessing.

**Notifications:** sent by one function (`onAccountEvent`) using the farm's
existing email settings; the result is stored on the event.

## 3. Firebase configuration

**Code changes that deploy with the project (no console change needed):**

- 3 new functions: `reportSignInFailure`, `lockAccount`, `onAccountEvent`
  (154 in total). `onAccountEvent` uses the existing email secrets.
- Database rules: `sessionFresh()` added to the covered-person check;
  `accountEvents` readable by owner/co-admins, written by nobody but the
  functions; `signInFailures` closed to everyone. File rules: `sessionFresh()`.
  No rule was loosened; all existing rule tests still pass.
- `signInFailures` is left out of backups (temporary counters).
- No new indexes (single-field queries only). No new secrets.

**Console settings for the owner to check (not changeable from here):**

1. Authentication → Settings → User actions → **Email enumeration
   protection: on** (default for new projects; older projects must switch it
   on). Without it, Firebase's own answers can reveal which emails exist even
   though the app's messages don't.
2. Authentication → Settings → **Password policy** (if offered for the
   project): minimum length 8, to match the app. Existing passwords keep
   working.
3. Authentication → Templates: the password-reset email's sender and link
   point at the live site (already in use; just confirm).

## 4. Roles and permissions

No role was added or removed, and no existing permission was widened.
Changes: (a) step-up on the sensitive functions listed in docs/MFA.md §1b;
(b) owner-only **Lock account** (cannot target the owner or oneself);
(c) security events readable by owner and co-administrators only;
(d) the 12-hour limit for the three money/team roles; (e) account password
minimum 8 (the Finance portal password keeps its own rules). Farmhands,
supervisors and vets see no change.

## 5. Tests and results

Run on this branch with `cd tests && node run-all.js --rules`
(emulators for Firestore, Storage, Auth):

| Suite | Result |
| --- | --- |
| Unit (8 suites incl. new *Account security*, 43 checks) | all passed |
| End-to-end in a browser (16 suites incl. new *stepup*, 34 checks) | all passed |
| Security rules + backend + tools on the emulators | all passed |

The exact counts of the last run are in section 5b below.

Mapping to the 10 requested staging tests — **automated** here, **to be
confirmed by hand in staging** (docs/drills/AUTH-DRILL.md):

| Test | Automated (this branch) | Staging (owner) |
| --- | --- | --- |
| Owner MFA enrolment | e2e mfa: set-up, recovery codes, policy needs code | to do |
| Co-admin enrolment | unit mfa: co-admin covered at "admins" | to do |
| Normal employee login | unit mfa + rules: farmhand unaffected; 12-hour limit never applies | to do |
| Wrong second factor | unit mfa: wrong code, 5-try lock, logged; e2e: wrong code refused | to do |
| Lost-device recovery | unit mfa: recovery code once; e2e: owner reset; emergency tool test | to do |
| Password reset | e2e stepup: request sent, same message for unknown emails, rate limit; unit: reset requests recorded | to do |
| Unauthorised MFA changes | unit: only owner changes policy; step-up on remove/replace/reset | to do |
| Sensitive financial operations | unit: Payout/Finance PIN, payroll, card settings require step-up; e2e prompt | to do |
| Session expiry + reauthentication | unit + rules: 12h limit per role; e2e: password re-entry, 12h sign-out | to do |
| Role enforcement | rules suites (P1, HR, money); e2e staff settings | to do |
| No unexpected employee lockout | unit: wrong passwords never lock; farmhand never hits 12h; drill report flags lockouts | to do |

**Not yet done:** a real end-to-end sign-in with a real authenticator app on
real Firebase. That is what the staging drill is for; until it passes, MFA is
not described as working.

### 5b. Last full run

20 December 2026, `node run-all.js --rules`: **677 checks, all passed** —
138 unit (8 suites), 250 end-to-end (16 suites), 289 rules, backend and tool
checks on the emulators. The emulator's own update check (to
firebase-public.firebaseio.com) was blocked by the network here; it does not
affect the tests.

## 6. Deployment status

| Where | Status |
| --- | --- |
| This branch | committed and pushed |
| Staging (`kenokip-farm-staging-5c97d`) | **not deployed** |
| Live (`kenokip-farm`) | **not deployed**; the earlier Phase 2B 2-step code is live with the level on *Nobody* |
| 2-step sign-in active | **no** |

Suggested order, each step only with the owner's approval:

1. Staging: deploy rules + functions + app to the test copy; run the drill;
   keep the report in `docs/drills/`.
2. Live: merge to `main` (Netlify publishes the app; the new app is safe with
   the old functions), then the same day
   `firebase deploy --project default --only firestore,storage` and
   `--only functions`; `node tools/check-deployed.js --project kenokip-farm`
   should show 154 functions. Anyone covered and signed in for over 12 hours
   is asked to sign in again — expected.
3. Owner enrols, makes recovery codes, chooses *Owner only*, tries it on phone
   and computer; co-administrators enrol; then *Owner and co-administrators*.
4. Monitor for 2 weeks: Settings → Team security → events (wrong codes,
   locks, new devices); the functions logs for `reportSignInFailure`,
   `onAccountEvent` errors; any staff report of being locked out.

## 7. Owner actions still required

1. Approve and run the staging deploy and the drill (about 45 minutes).
2. Check the three console settings in section 3.
3. Approve the live deploy; then enrol, print recovery codes, and switch on
   step by step (section 6).
4. Tell co-administrators what will happen at their next sign-in (docs/MFA.md §3).
5. Still open from earlier: confirm the live database rules include
   `match /meta/restoreStatus`, and the four console settings offered for
   backups (point-in-time recovery, export bucket, soft delete, owner/IAM
   review).

## 8. Remaining risks

- **Custom MFA, not Firebase's own.** The second factor is enforced by this
  app's rules and functions, not by Firebase Auth itself: a password still
  produces a Firebase sign-in token, which is useless for farm data until the
  code is entered, but Firebase-level features outside this app (none in use
  today) would not see the factor.
- **Wrong-password reports come from the app.** Someone guessing passwords
  with their own script isn't recorded here; Firebase's own throttling and
  email enumeration protection (section 3) are what stop them.
- **Password reset answers:** the same for every email, except when the farm's
  email sending fails for a real account (then the app falls back to
  Firebase's own email). Low risk; it only shows in that failure case.
- **Owner's own account:** recovery depends on the recovery codes or the
  emergency tool (needs the owner's Google Cloud access). Lose both and the
  Firebase console (Google account) is the last resort.
- **Email delivery:** alerts depend on the farm's email settings; a failed
  send is recorded on the event but not retried.
- **Device ids** can be cleared with the browser data; then a known device is
  reported as new once (a false alarm, not a lockout).
- **The 12-hour limit is only checked by the app while online**, so offline
  farm work is never cut off; the server applies it when the device
  reconnects.
