# Email setup (password reset, welcome emails, test email)

The app sends emails through the farm's Gmail account, using a Google **app password**. Both are stored as Firebase secrets on the server and never reach the app or the browser.

## Why reset emails were not arriving

- **Wrong sender.** The old "Forgot password?" used Firebase's built-in email. It comes from `noreply@<project>.firebaseapp.com`, which Gmail often files in **Spam** or **Promotions**.
- **Hidden errors.** The app always said "a reset link is on its way", even when sending failed.
- **Nobody could see what happened.** Problems like a mistyped team email, or too many requests, were never logged anywhere.

## What changed

- **Branded email.** "Forgot password?" now sends a Kenokip Farm email from your Gmail.
  - Firebase still creates the reset link: random, single-use, and it expires after about an hour.
  - The app never sees or stores the link.
- **Built-in email as backup.** If Gmail is not set up, or a send fails, the app falls back to Firebase's built-in email.
- **Every send is logged.** You can see each email under **Team → Email delivery**, marked sent, not sent or failed, with the exact error.
- **Limits on reset requests.** The same email gets at most 3 requests in 15 minutes, and the same device at most 10 an hour.
- **Admin tools on the Team page:**
  - **Send me a test email**, to prove the setup works.
  - **Email reset link** for each team member.
  - A **welcome email** with a "set my password" link when you add someone.

## 1. Create a Gmail app password (once)

Use the Gmail account the emails should come from.

1. Turn on **2-Step Verification**: Google Account → Security.
2. Open <https://myaccount.google.com/apppasswords>.
3. Create an app password and name it "Kenokip Farm app".
4. Copy the 16-character password. Never paste it into the app, a chat or a screenshot.

## 2. Store it as Firebase secrets

From `pwa-build`:

```
firebase functions:secrets:set GMAIL_USER
firebase functions:secrets:set GMAIL_APP_PASSWORD
```

Type the values when it asks:
- `GMAIL_USER` is the Gmail address.
- `GMAIL_APP_PASSWORD` is the 16-character app password.

Don't add quotes. Spaces in the app password are fine.

## 3. Deploy (in this order)

```
cd functions
npm install
cd ..
firebase deploy --only functions
```

Then open the app as administrator and save any small change, for example log today's eggs. That builds the new public copy of the farm record that guests see. After that:

```
firebase deploy --only firestore:rules
```

Push the app files to GitHub as usual so Netlify publishes them.

## 4. Allow the app's address in Firebase (once)

In the Firebase console, go to **Authentication → Settings → Authorized domains**. Add your Netlify address (for example `kenokip-farm.netlify.app`) and any custom domain you use.

Without this step, reset emails still work, but people won't be taken back to the app after choosing their new password.

## 5. Test

1. Go to **Team → Email delivery → Send me a test email**.
   - **"Email sent"**: check your inbox, and Spam.
   - **"535 … Username and Password not accepted"**: the app password or the Gmail address is wrong. Run step 2 again, then `firebase deploy --only functions`.
   - **"Email is not set up yet"**: the secrets are missing.
2. Sign out, tap **Forgot password?**, and enter your own email. You should get the green-and-gold Kenokip Farm email.
3. In **Team**, check that every member's email address is spelled correctly. A mistyped address can never receive a reset email.

## Limits

- Gmail sends about **500 emails a day**, which is plenty for the team, applications and contact messages.
- For a higher volume later, switch to SendGrid. The order emails already support it.
