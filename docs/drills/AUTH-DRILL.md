# Sign-in security drill (staging)

Run this on the **test copy** (`kenokip-farm-staging-5c97d`) before the
account security changes go to the live farm, and again whenever sign-in
changes. It takes about 45 minutes with two phones (or one phone and one
computer). Use made-up names only; no real staff, pay or money data.

2-step sign-in must not be described as working until every check below is
ticked here **and** the owner's first live sign-in with a code has worked.

## Before you start

1. Deploy this branch to the test copy only (docs/setup/SETUP-STAGING.md),
   always naming the test project:

   ```bash
   firebase deploy --project kenokip-farm-staging-5c97d --only firestore,storage
   firebase deploy --project kenokip-farm-staging-5c97d --only functions
   ```

   and open the test copy of the app (`staging--kenokipfarm.netlify.app`, or
   the branch preview pointed at staging).
2. On your computer, with your Google account signed in to gcloud:

   ```bash
   cd functions && npm ci && cd ..
   node tools/auth-drill.js setup --project kenokip-farm-staging-5c97d
   ```

   It prints three test accounts (co-administrator, Financial Staff,
   farmhand) with one-time passwords **on your screen only**. Keep the
   terminal open; don't paste them anywhere.
3. Write down the start time (for the report), e.g. `2026-12-21T08:00`.

## The 10 checks

| # | Do this | Expected |
| --- | --- | --- |
| 1 | **Owner enrolment.** Sign in as yourself (the staging owner). Settings → Your account → set up the authenticator app; make recovery codes and keep them. Then Team security → *Who needs a code*: **Owner and co-administrators**, with your current code. Sign out and in. | The code screen appears after the password; the right code opens the app. |
| 2 | **Co-administrator enrolment.** Sign in as *Drill Co-admin* on the second device. | After the password, the app walks them through setting up the authenticator and shows 8 recovery codes; then the app opens. |
| 3 | **Normal employee login.** Sign in as *Drill Farmhand*. | No code asked. The farmhand's pages work as before. |
| 4 | **Wrong second factor.** Sign in as Drill Co-admin and type a wrong code three times, then the right one. | Each wrong code is refused with a message; the right one works. Settings → Team security (as owner) shows *Wrong sign-in code* events. (5 wrong in a row lock code entry for 15 minutes; try it once if you like — the owner gets an email.) |
| 5 | **Lost device.** (a) As Drill Co-admin, sign in with a recovery code instead of the app code. (b) As owner: the co-admin's row → *Reset authenticator* (asks for your code). The co-admin signs in again and sets up again. | (a) works once, the co-admin and owner get an email, an event *Recovery code used*. (b) event *Authenticator reset*, email to the co-admin, set-up offered at their next sign-in. |
| 6 | **Password reset.** Sign out, *Forgot password?* with the staging owner's email; follow the link; set a new password (at least 8 characters); sign in. Also try *Forgot password?* with an email that has no account. | Both show the same "check your email" message. The real one gets the email, and the reset works. Event *Password reset requested*. |
| 7 | **Unauthorised 2-step changes.** As Drill Co-admin, try to change *Who needs a code* and to reset someone's authenticator. As Drill Finance, try to remove the owner's authenticator (not offered in the app). | The co-admin doesn't see the owner-only controls; a forced request is refused by the server. Write down what the app showed. |
| 8 | **Sensitive money actions.** As owner: set a Payout PIN; change a made-up payroll person's pay. Wait 6 minutes and do another. | The app asks "Confirm it's you" with the authenticator code; *Cancel* changes nothing; the right code goes through. After 5 minutes it asks again. Event *Payout PIN set*, with an email. |
| 9 | **Session and re-entering the password.** As Drill Co-admin **with the authenticator reset** (from check 5b, before setting up again) or as a co-admin without the app: wait 16 minutes after signing in, then change a farm setting. | The app asks for the password again; a wrong password is refused; the right one goes through. (The 12-hour limit is covered by the automated tests.) |
| 10 | **Role enforcement.** As Drill Farmhand, look for Payroll, Finance, Team and Settings. | Not available. Nothing about pay or money is shown. |

Also check, before you finish: **no one was locked out unexpectedly** — every
test account could sign in when it should.

## Report and clean up

```bash
node tools/auth-drill.js report  --project kenokip-farm-staging-5c97d --since 2026-12-21T08:00
node tools/auth-drill.js cleanup --project kenokip-farm-staging-5c97d
```

The report lists, for each check, what the server recorded (security events,
sign-ins, change log), with a box for you to tick; it never marks anything as
passed by itself. It also flags any account that was switched off without
*Lock account*. Tick the boxes, add notes, and keep the file in
`docs/drills/` (it contains no passwords or codes).

Then set the test copy's *Who needs a code* back to what you want there.
