# Setting up the test copy (staging)

A test copy is a second, separate Firebase project with made-up data, plus a
second web address. Changes are tried there first, so a mistake can never
touch the real farm's records, money or staff.

The app already knows how to use it: when it is opened from the test address,
it connects to the test project instead of the real one, and shows a yellow
**"Test copy"** bar at the top. Until the steps below are done, Netlify
preview addresses still use the **real** farm, and show a red bar saying so.

It costs nothing extra on the free (Spark) plan for the app and rules. The
backend (Cloud Functions) needs the Blaze plan, like the real project; with
test-only use it stays within the free monthly amounts.

## 1. Create the test Firebase project (owner, about 15 minutes)

1. Go to <https://console.firebase.google.com> → **Add project**, name it
   `kenokip-farm-staging`. Google Analytics: off.
2. **Build → Firestore Database → Create database**, location **eur3**
   (same as the real farm), start in *production mode*.
3. **Build → Authentication → Get started → Email/Password → Enable.**
4. **Build → Storage → Get started.**
5. **Project settings (gear) → General → Your apps → Web (`</>`)**, name it
   `Kenokip Farm (test)`. Copy the `firebaseConfig` block it shows. These
   values are not secret.
6. **Authentication → Settings → Authorized domains → Add domain**:
   `staging--kenokipfarm.netlify.app`.

## 2. Point the app at it

In `farm.config.js`, fill in `staging`:

```js
staging: {
  hosts: ['staging--kenokipfarm.netlify.app'],
  firebase: { apiKey: '…', authDomain: 'kenokip-farm-staging-5c97d.firebaseapp.com',
              projectId: 'kenokip-farm-staging-5c97d', storageBucket: '…',
              messagingSenderId: '…', appId: '…' }
}
```

The app refuses to use this if `projectId` is the real project, so it can't
be pointed at the real farm by mistake. The real address
(`kenokipfarm.netlify.app`) always uses the real project.

## 3. Give it a web address (Netlify)

Netlify → the site → **Site configuration → Build & deploy → Branches and
deploy contexts → Branch deploys → Let me add individual branches** → add
`staging`. Then create the branch on GitHub:

```bash
git checkout main && git pull
git checkout -b staging && git push -u origin staging
```

It appears at `https://staging--kenokipfarm.netlify.app`. To try a change,
merge it into `staging` first; when it looks right, merge it into `main`.

## 4. Put the rules and backend on it

From the project folder on your computer:

```bash
firebase use --add            # pick kenokip-farm-staging, alias: staging
firebase deploy --project staging --only firestore,storage
firebase deploy --project staging --only functions   # needs Blaze
firebase use default          # back to the real project
```

The first functions deploy needs **every secret the code names to exist** on
the test project (Firebase refuses the deploy otherwise), and the Secret
Manager API switched on. Give them placeholder values, never the real farm's
keys: an unknown `MPESA_ENV` means sandbox, so payment calls only reach
Safaricom's sandbox and fail there. Windows (cmd), from the project folder:

```bat
echo staging-not-set> %TEMP%\kf-placeholder.txt
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" > %TEMP%\kf-receipt.txt
firebase functions:secrets:set RECEIPT_SIGNING_SECRET --project kenokip-farm-staging-5c97d --data-file %TEMP%\kf-receipt.txt
for %s in (AFRICASTALKING_API_KEY AFRICASTALKING_SENDER_ID AFRICASTALKING_USERNAME AFRICASTALKING_VOICE_NUMBER AFRICASTALKING_WA_NUMBER GMAIL_APP_PASSWORD GMAIL_USER INTASEND_API_SECRET INTASEND_WEBHOOK_SECRET MPESA_ACCOUNT_TYPE MPESA_B2C_CERT MPESA_CALLBACK_BASE_URL MPESA_CONSUMER_KEY MPESA_CONSUMER_SECRET MPESA_ENV MPESA_INITIATOR_NAME MPESA_INITIATOR_PASSWORD MPESA_PASSKEY MPESA_PAYOUT_CONSUMER_KEY MPESA_PAYOUT_CONSUMER_SECRET MPESA_PAYOUT_PASSKEY MPESA_PAYOUT_SHORTCODE MPESA_SECURITY_CREDENTIAL MPESA_SHORTCODE MPESA_STORE_NUMBER MPESA_WEBHOOK_SECRET ORDER_PAGE_BASE_URL SENDGRID_API_KEY SENDGRID_FROM_EMAIL) do firebase functions:secrets:set %s --project kenokip-farm-staging-5c97d --data-file %TEMP%\kf-placeholder.txt
```

(In a `.bat` file write `%%s` instead of `%s`.) With placeholder email
settings, the test copy sends no email: each security event records the
failed send instead. To test the emails too, set `GMAIL_USER` and
`GMAIL_APP_PASSWORD` to a separate test Gmail account's app password.

## 5. Make yourself the owner and add made-up records

Open the test address, create an account, and use the one-time *Become
administrator* step, as on the real farm. Add made-up staff to try roles.

To fill it with a sample farm (made-up flock, 30 incomes, 30 expenses), from
the project folder:

```bash
cd functions && npm ci && cd ..
gcloud auth application-default login
node tools/seed-staging.js --project kenokip-farm-staging-5c97d
```

The tool **refuses** to run against `kenokip-farm` or any project whose name
doesn't contain staging, test, demo or dev.

## 6. Optional: App Check on the test copy

Create a separate reCAPTCHA Enterprise key in the **test** project (App Check
→ Apps) for `staging--kenokipfarm.netlify.app`, and put it in
`farm.config.js` → `staging.appCheckSiteKey`. The real farm's key is never
used on the test copy.

## Switching between real and test (developers)

| You want | Do this |
| --- | --- |
| Look at a change on the test copy | Push the branch; open its Netlify address `<branch>--kenokipfarm.netlify.app` or the pull request's *Deploy Preview* link. Yellow bar = test project. |
| Deploy rules/functions to the test copy | `firebase deploy --project staging --only …` |
| Deploy to the real farm | `firebase deploy --project default --only …` (only after approval) |
| See which project the command line points at | `firebase use` |
| Run everything locally without any project | `cd tests && node run-all.js --rules` (emulators only) |

Netlify builds a *Deploy Preview* for every pull request and a branch address
for every branch listed under *Branch deploys* (step 3). To get a branch
address for the development branch as well, add
`claude/poultry-repo-review-4mngt6` (or set Branch deploys to *All*). All of
these addresses (`…--kenokipfarm.netlify.app`) use the test project once step
2 is done.

## How staging is kept away from the real farm

- The app picks the project from the web address. Only addresses with `--`
  in them (previews and branches) or listed in `staging.hosts` can use the
  test project, and the real address can never use it
  (`tests/unit/staging.test.js` checks this).
- The app refuses a "test" setting that has the real project id.
- The test project has its own accounts, database, files and functions. A
  person signed in to the test copy has no token for the real project, so the
  real database rules refuse everything they send there.
- The seed tool refuses the real project.
- The test project has no real payment keys, so it cannot move money.
- Before step 2 is done, previews use the real farm and show a **red** bar
  saying so.

To check after setting it up: open the test address, sign in, and open
**Settings → Team security → Check connections**; then in the Firebase
console of the **real** project, **Authentication → Users** must not list the
test account you just created.

## Rules for using it

- Never copy real records, phone numbers or salaries into the test copy.
- Always deploy to staging with `--project staging`. A plain `firebase
  deploy` goes to the real farm (`default` in `.firebaserc`).
- The automated checks (`tests/`) run on GitHub for every change anyway;
  the test copy is for looking at it with your own eyes on a phone.
