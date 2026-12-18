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
  firebase: { apiKey: '…', authDomain: 'kenokip-farm-staging.firebaseapp.com',
              projectId: 'kenokip-farm-staging', storageBucket: '…',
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

Payment secrets are **not** needed on the test project: without them the app
shows "Payments are paused", which is the safe behaviour. Only set test
(sandbox) M-Pesa keys there, never the real ones.

## 5. Make yourself the owner

Open the test address, create an account, and use the one-time *Become
administrator* step, as on the real farm. Add made-up staff to try roles.

## Rules for using it

- Never copy real records, phone numbers or salaries into the test copy.
- Always deploy to staging with `--project staging`. A plain `firebase
  deploy` goes to the real farm (`default` in `.firebaserc`).
- The automated checks (`tests/`) run on GitHub for every change anyway;
  the test copy is for looking at it with your own eyes on a phone.
