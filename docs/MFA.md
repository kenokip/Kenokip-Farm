# 2-step sign-in (MFA): policy, rollout and recovery

After the password, covered people also type a 6-digit code from an
authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…).
A stolen or guessed password alone then opens nothing: not the screens, not
the database, not the stored files, not the backend.

**Status:** built and tested, **not deployed**, and **off** by default. Nothing
changes for anyone until the owner deploys it *and* chooses who it covers.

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
| 0 | Deploy rules + functions + app (Phase 2B deploy) with the level on *Nobody*. | Owner | App works as before. Team security card shows the 2-step section. |
| 1 | Owner sets up the authenticator (Settings → Your account), then makes recovery codes and stores them offline. | Owner | Recovery codes printed. |
| 2 | Owner chooses **Owner only** (needs the current code). Signs out and back in once to try it, on phone and computer. | Owner | Code screen appears, then the app works normally. Test one recovery code. |
| 3 | Co-administrators and Financial Staff set up the authenticator. The card lists anyone not set up yet. | Each person | The *Not set up yet* list is empty. |
| 4 | Owner chooses **Everyone who handles money**. | Owner | Ask each covered person to sign in once. Watch the change log for *locked* entries for a week. |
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
