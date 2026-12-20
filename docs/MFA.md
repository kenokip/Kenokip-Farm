# 2-step sign-in (MFA): policy, rollout and recovery

After the password, covered people also type a 6-digit code from an
authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).
A stolen or guessed password alone then opens nothing: not the screens, not
the database, not the stored files, not the backend.

**Status (20 Dec 2026):** the 2-step sign-in code (Phase 2B) is **deployed to
the live project with the level on *Nobody***, so it is **not active for
anyone yet**. The account security additions below (confirming sensitive
actions, the 12-hour sign-in limit, security events, Lock account) are built
and tested on this branch and **not deployed**. 2-step sign-in must not be
described as active until the staging drill (docs/drills/AUTH-DRILL.md) and
then the owner's own live sign-in with a code have both worked. Full report:
docs/ACCOUNT-SECURITY-REPORT.md.

---

## 1. Policy

The owner picks one level on the **Settings → Team security → 2-step sign-in** card:

| Level | Who must enter a code at sign-in |
| --- | --- |
| Nobody (default) | nobody: sign-in works exactly as today |
| Owner only | the administrator |
| Owner and co-administrators | administrator, co-administrators |
| Everyone who handles money | administrator, co-administrators, Financial Staff |

**Recommended:** start with *Owner only*, move to *Everyone who handles money*
once those people have set up their app (section 3). Farmhands and other staff
are not covered; their access is already limited to their own work.

How it is enforced (all four places, so the app screen is not the only lock):

1. **The app**: after the password, a covered person sees a code screen and
   nothing else until the code is accepted.
2. **Database rules** (`firestore.rules`): every read and write by a covered
   person is refused until this sign-in was verified with a code.
3. **File rules** (`storage.rules`): the same for photos, receipts and backups.
4. **Backend functions**: every callable function refuses a covered person's
   unverified sign-in, except the few needed to type the code or set up the
   app (`getMfaStatus`, `verifySignInMfa`, the authenticator set-up pair).

Technically: a covered person carries `mfaReq: true` in their sign-in token,
and the backend adds this sign-in's time (`auth_time`) to a short list in the
token once the code is right. A new password sign-in has a new time, so it
needs a new code. The rules and functions compare the two.

Other protections:

- 5 wrong codes lock code entry for 15 minutes, and the owner sees *2-step
  sign-in locked* in the change log.
- Changing the level needs the owner's own current code, so the owner can't
  turn it on without a working app, and someone at the owner's unlocked phone
  can't turn it off without the code.
- During an unverified sign-in, nobody can replace an already-set-up
  authenticator (so a password thief can't enrol their own phone).

## 1b. Account security around it

**Confirming sensitive actions ("step-up").** The server asks for fresh proof
before: changing someone's role, job, password or on/off state; adding or
deleting an account; permissions; the team security, backup, payroll and card
payment settings; adding a person to payroll or changing their pay or payout
details; setting a Payout or Finance PIN; replacing or removing an
authenticator; resetting someone's authenticator or Finance portal code; the
Finance portal password; adding or removing a sensor box; locking an account;
making new recovery codes. This is checked in the functions, so it holds even
if the app is bypassed.

- With an authenticator app: the current 6-digit code (recovery codes are
  not accepted here). Wrong codes count toward the same 5-tries lock and are
  recorded as *Wrong confirmation code*.
- Without one: a password sign-in in the last 15 minutes; otherwise the app
  asks for the password again.
- After a success, the same sign-in needs no new proof for 5 minutes. Another
  sign-in (for example a stolen session on another device) needs its own.

The app shows a "Confirm it's you" box whenever the server asks, then sends the
same request again; *Cancel* changes nothing.

**12-hour sign-in limit.** Owner, co-administrators and Financial Staff sign
in again after 12 hours, however active they are: in the functions
(`mfaGate.js`), in the database and file rules (`sessionFresh()`), and in the
app. Farmhands, supervisors and vets are not affected (only the inactivity
sign-out the owner sets in Team security), so nobody working on the farm is
cut off by it. The app checks it only while online.

**Security events** (`accountEvents`, written only by the functions, readable
only by the owner and co-administrators; Settings → Team security): wrong
passwords (5, 10, 25, 50 a day per account, as reported by the app), wrong
sign-in codes, code locks, new devices, authenticator set-up / reset,
recovery codes used, 2-step setting changes, Payout PIN changes, password
reset requests, locked accounts. The important ones also email the account
holder and/or the owner (wrong passwords ×10, code lock, recovery code used,
authenticator reset, new device for a money account, 2-step setting changed,
Payout PIN set, account locked).

**Wrong passwords never lock an account.** They are recorded and, at 10 a
day, emailed. Firebase itself slows down many tries from one device. Sign-in
messages are the same for "no such account" and "wrong password".

**Lock account** (owner; Settings → Team security → the person's row): for an
account that may be in someone else's hands. Sign-in switched off, every
session ended, its authenticator, recovery codes and Finance PINs cleared,
the person emailed. To give it back: switch the account on (Team page), send a
reset link, and they set up the authenticator again. The owner's own account
can't be locked this way; see section 2, step 3, and docs/RECOVERY.md.

## 2. Recovery (never lose access)

Three ways back in, from easiest to last resort:

1. **Recovery codes.** Settings → Team security → **New recovery codes** gives 8
   one-time codes (format `ABCD-2345`). Print them or keep them in a safe
   place. On the code screen, choose *Use a recovery code*. Each works once;
   using one is written to the change log. Making new codes cancels the old ones.
2. **The owner resets that person's authenticator.** Settings → Team
   security → the person's row → **Reset authenticator**. Their old app stops working and their recovery codes
   are cancelled; at the next sign-in they are walked through setting up again.
3. **Owner emergency tool** (when the owner is locked out and has no recovery
   codes). From a computer that can deploy the project:

   ```bash
   cd functions && npm ci && cd ..
   gcloud auth application-default login
   node tools/reset-mfa.js --project kenokip-farm --email <the owner's email>
   ```

   It turns the policy **off for everyone**, removes the flags from every
   account, clears that person's authenticator and recovery codes, and writes
   a line to the change log. Sign in again (password only), set up the app,
   make new recovery codes, then turn the level back on.

## 3. Rollout plan (needs the owner's approval at each step)

No one is locked out by any step: a covered person without an authenticator is
asked to set one up at their next sign-in, after their password, and the code
from that set-up counts as their verification.

| Step | What | Who | Check before the next step |
| --- | --- | --- | --- |
| 0 | Deploy rules + functions + app with the level on *Nobody* (done for Phase 2B on 20 Dec; the account security additions still to deploy, **staging first**, docs/drills/AUTH-DRILL.md). | Owner | App works as before. Team security card shows the 2-step section and the security overview. |
| 1 | Owner sets up the authenticator (Settings → Your account), then makes recovery codes and stores them offline. | Owner | Recovery codes printed. |
| 2 | Owner chooses **Owner only** (needs the current code). Signs out and back in once to try it, on phone and computer. | Owner | Code screen appears, then the app works normally. Test one recovery code. |
| 3 | Co-administrators and Financial Staff set up the authenticator. The card lists anyone not set up yet. | Each person | The *Not set up yet* list is empty. |
| 3b | Owner chooses **Owner and co-administrators** (the agreed target). | Owner | Each co-administrator signs in once with a code. Watch *Account security events* for a week. |
| 4 | Optional, later: **Everyone who handles money** (adds Financial Staff). | Owner | Ask each covered person to sign in once. Watch the security events for *locked* entries for a week. |
| Undo | Choose *Nobody* (needs the code), or run the emergency tool. | Owner | — |

Things to tell staff before step 4: "After your password the app will ask for
the 6-digit code from your authenticator app. If you lose your phone, ask the
owner to reset it; don't create a new account."

## 4. What it does not cover

- Staff not in the chosen level (they keep password-only sign-in).
- Signing in on another farm's licence site (separate project).
- Firebase's own built-in multi-factor (Identity Platform) is **not** used: the
  app's Firebase library version doesn't support its authenticator-app factor,
  and switching would mean a library upgrade (see the Phase 2B report, Task 6).
  The design here can be swapped for it later without changing the policy.

## 5. Tests

- `tests/unit/mfa.test.js`: who is covered, token checks, the function gate,
  exemptions, recovery code format, the App Check switch.
- `tests/rules/mfa.test.mjs`: database and file rules refuse unverified
  covered sign-ins and allow verified and uncovered ones.
- `tests/e2e/mfa.test.js`: the code screen, set-up, recovery codes, policy
  card, connection check, the owner resetting a lost phone.
- `tests/rules/resetmfa.test.cjs`: the emergency tool, against the Auth emulator.
- `tests/unit/accountsec.test.js`: confirming actions, the 12-hour limit,
  wrong-password reports (no enumeration, no lockout), new devices, Lock
  account, and that every sensitive function asks for confirmation.
- `tests/e2e/stepup.test.js`: the "Confirm it's you" box (code and password),
  cancel, the 12-hour sign-out, sign-in error wording, the security overview.
- `tests/rules/mfa.test.mjs` also covers the 12-hour limit in the rules and who
  can read security events; `tests/rules/tools.test.cjs` the drill tool.
