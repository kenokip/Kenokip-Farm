# Finance security update — what's new, and one optional manual step

This update adds four things: a second way to unlock the Finance portal
(fingerprint/Face + your own PIN), a lockout that shuts the whole portal
after 3 wrong attempts on either method and alerts you immediately, a
"Finance security" log of every attempt (with rough location), and a
tightening of the M-Pesa webhook URLs so a stranger can't feed them fake
payment data. Almost all of it works the moment you deploy — one piece
(the webhook tightening) needs a manual step, explained below, and it's
safe to skip for now if you want to come back to it later.

## An honest read on "can someone hack it"

Worth saying plainly, since this update was built in response to that
exact question:

- **Nobody outside this app ever sees your real M-Pesa PIN or password.**
  A deposit via "Add via M-Pesa" pops Safaricom's own PIN screen on your
  phone — this app never touches that PIN. Your Safaricom API credentials
  live only as encrypted secrets on Google's servers, never in the code or
  the GitHub repo.
- **"Know where the hacker is" is real, but limited.** Every wrong Finance
  attempt is logged with the device/browser used and a rough location
  worked out from its IP address (city-level at best, sometimes only
  country-level) — genuinely useful, but not an exact address, and not a
  name. Someone using a VPN or mobile data can make that location wrong on
  purpose. Treat it as a strong clue, not proof.
- **The lockout is the actual defense, the location is a clue on top of
  it.** Three wrong tries — on the password+code method, the new
  fingerprint+PIN method, or a mix of both — locks the whole Finance
  portal for everyone, including with completely correct details,
  until the administrator clears it from Settings → Team → Finance
  security. That's what actually stops repeated guessing; nothing about
  it depends on figuring out who's guessing.
- **"No one can ever hack it" isn't a promise any real system can make.**
  What this update does is raise the cost of trying (3 strikes and it
  locks, and you're told immediately) and close a real gap that existed
  in the M-Pesa webhooks (below). Keep an eye on Settings → Team →
  Finance security occasionally, especially after a lock — that's how a
  genuine attempt would actually surface.

## What needs a deploy

**Correction from an earlier version of this file:** it previously said
Firebase installs the new `@simplewebauthn/server` package automatically —
that was wrong, and is why `firebase deploy --only functions` failed with
`Cannot find module '@simplewebauthn/server'`. Before Firebase uploads your
functions, its CLI has to load them on your own computer first (to work out
what each function is), and that step needs the package physically present
in `functions/node_modules` already — nothing installs it for you. One
extra step fixes it for good:

```
cd functions
npm install
cd ..
firebase deploy --only functions
firebase deploy --only firestore:rules
```

Only that first `npm install` is new — every future `firebase deploy`
after this one goes back to normal, with no extra step, unless a later
update adds another new package (I'll always call it out here if so).

**If `firebase deploy --only firestore:rules` says it can't understand
that target:** that means `firebase.json` doesn't yet know about
`firestore.rules` at all — a gap that predates this update, not something
this update caused, but worth fixing now that a real security rule change
(the `securityEvents` collection) depends on it actually deploying. Open
`firebase.json` and confirm it has a `"firestore"` key like this (this zip
already includes the fixed file):
```json
{
  "functions": [ ... ],
  "firestore": { "rules": "firestore.rules" }
}
```
Once that's in place, `firebase deploy --only firestore:rules` will work —
and it's worth doing an extra check afterward, in the Firebase console
under Firestore Database → Rules, that what's shown there now matches
`firestore.rules` in this project. If `firebase.json` was missing that key
for a while, your live rules may have been out of date with this file for
some time.

## The one optional manual step: locking down the M-Pesa webhook URLs

**What the gap was:** `c2bConfirmation` and the other M-Pesa webhook
endpoints are public URLs (Safaricom has to be able to reach them from the
internet). Cloud Function URLs follow a predictable pattern, and this
project's Firebase project ID isn't a secret — it's visible in the app's
own settings. That meant, in principle, a stranger who worked out or found
that URL could send it a fake "payment received" and have it show up in
your Finance/Income, even though no real money moved. It could NOT let
anyone take money out or see your real M-Pesa PIN — just plant a fake
income entry.

**The fix:** every webhook URL requires a secret value that only you know,
checked before anything is recorded.

> **Required since December 2026.** If `MPESA_WEBHOOK_SECRET` is not set,
> every M-Pesa callback is refused and the app won't start M-Pesa requests
> (deposits, payouts, salary payments, bank payments, balance and status
> checks) — it shows "Payments are paused: the webhook secret … is not
> set". Bank payouts through IntaSend need `INTASEND_WEBHOOK_SECRET` in the
> same way. Earlier versions skipped the check when the secret was missing,
> which let anyone who knew the URL post a fake payment. STK/B2C webhooks carry it as `?key=...`
in the URL; the C2B ones carry it as part of the URL's path instead (see
step 4) — different because of how each kind of URL reaches Safaricom (see
the note inside step 4).

1. Pick a long random value — anything works, e.g. run this once and copy
   the result:
   ```
   node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
   ```
2. Set it as a Firebase secret (same way you set the M-Pesa ones):
   ```
   firebase functions:secrets:set MPESA_WEBHOOK_SECRET
   ```
   Paste the value when prompted.
3. Deploy functions so the new secret takes effect:
   ```
   firebase deploy --only functions
   ```
   From this point on, "Add via M-Pesa" (STK Push) and "Send via M-Pesa"
   (payouts) automatically include the key — nothing else to do for those.
4. For the till/paybill "someone pays you directly" path (C2B), the URLs
   were registered with Safaricom once, up front — they need re-registering
   with the key attached. **Note:** unlike STK/B2C, the C2B key is appended
   as a URL *path* segment (`.../c2bConfirmation/<key>`), not `?key=...`.
   That's deliberate: Safaricom's C2B registration stores this URL once for
   your whole shortcode, and is widely reported to silently drop everything
   after `?` from what it stores — so a `?key=...` version can look
   perfectly correct on both ends and still never actually arrive on a real
   payment. A path segment can't be dropped that way. `registerC2BUrls.js`
   handles this automatically; you don't need to do anything differently
   here, just be aware the printed URLs won't have a `?` in them.
   - Open `functions/c2b.env` (the file you already made for the original
     M-Pesa setup — see `SETUP-MPESA.md` if you don't have one yet).
   - Add this line, using the SAME value from step 1:
     ```
     MPESA_WEBHOOK_SECRET=your-long-random-value-here
     ```
   - Run:
     ```
     cd functions
     npm run register-c2b
     ```
   **Do steps 2–4 close together.** Between finishing step 3 and running
   step 4, a direct till/paybill payment from someone else's phone won't
   record itself automatically (everything else keeps working — deposits
   you start yourself, and Finance/Income in general, are unaffected).
   Do all of it in one sitting: with the December 2026 version, direct
   till/paybill payments are only recorded once step 4 is done.

   **If step 4 fails with `"URLs are already registered"` (error code
   500.003.1001):** this is Safaricom's own limitation, not a bug — in
   production, `registerurl` only ever succeeds ONCE per shortcode, ever.
   If your till/paybill already has URLs on file (even old ones from before
   this security step existed), the API refuses to change them, no matter
   what you resubmit. There is no API call that updates or clears an
   existing registration; only Safaricom can do that on their end. The
   updated `register-c2b` script now prints the exact Confirmation and
   Validation URLs it was about to submit even when this happens — copy
   those two URLs and email them to Safaricom API/Daraja support
   (apisupport@safaricom.co.ke, or your Daraja portal's support channel),
   asking them to update the URLs already registered for your shortcode to
   those two. Once they confirm it's done, you do not need to run the
   script again — the change takes effect on Safaricom's side immediately.
   While you're waiting on them, till/paybill payments still won't
   auto-record (same as the note above), but everything else is unaffected.

## Fingerprint / Face + PIN unlock for Finance

From **Settings → Your account**, once this update is deployed:

1. Set a personal Finance PIN (4–8 digits) — yours alone, separate from
   the shared Finance portal password and from your own sign-in password.
   Nobody else, not even another administrator, can see it.
2. Tap **Set up fingerprint / Face unlock** — your browser/device's own
   fingerprint or Face prompt appears (Windows Hello, Touch ID, Android's
   fingerprint sheet, whatever the device already uses). This app never
   sees your actual fingerprint or face — only a signed "yes, verified"
   result, the same way any website using a security key works.
3. From then on, the Finance portal gate offers a second tab —
   **Fingerprint + PIN** — as a faster alternative. The original password
   + authenticator-code method still works exactly as before; this is an
   additional door, not a replacement, and either one on its own (a stolen
   phone with the fingerprint but not the PIN, or vice versa) still can't
   get in.

**Browser support:** needs a reasonably current Chrome, Edge, or Safari.
On an older or less common browser, that tab simply doesn't appear and the
password + code method is the only one shown — nothing breaks, there's
just no fallback within that same browser for the newer method.

**If a phone is lost:** remove that device from **Settings → Your
account** (the entry shows a name like "Windows · Chrome" or similar) from
any other device where you're still signed in. The lost phone's PIN entry
alone can't get in without the fingerprint too, and vice versa.

## Finance security log

**Settings → Team → Finance security** (administrator only) shows:

- Whether the portal is currently locked, with a **Clear lock** button
  (asks for your main authenticator code — the one already used to reveal
  Finance figures and send M-Pesa payouts, not the Finance portal one —
  so clearing a lock still requires proving it's really you).
- Every attempt, successful or not: when, which method, the device/browser
  used, a rough IP-based location, and the account involved.

You'll also get an **Urgent** alert (the same banner/sound/notification
system as an Urgent team message, plus a real push if you've set that up)
the moment any attempt is wrong, and again if it locks — no need to go
looking for it.

## Administrator's quick PIN / fingerprint unlock

A second update, on top of everything above, at the administrator's own
request — a faster, single-factor door that exists **only on the
administrator's account**. Nobody else's login offers this; every other
role keeps exactly the password + code and fingerprint + PIN methods
described above, unchanged.

- **Opening Finance** now defaults (for the administrator only) to a
  full-screen PIN pad — enter your personal Finance PIN and it unlocks the
  moment the last digit is typed, no button to press — or tap **Use
  fingerprint / Face instead** to unlock with just that, no PIN needed
  either way. This replaces having to enter *both* together. The original
  password + authenticator-code method is still one tap away (**Use
  password + code**) and is untouched — that's still the method every
  other role uses, and it's still exactly how the administrator's own
  Finance portal authenticator code works, "at the opening" only.
- **Sending money via M-Pesa** now asks for your Finance PIN or
  fingerprint/Face instead of a code from the main authenticator app. The
  main authenticator app is no longer part of the payout flow at all — it's
  reserved for opening the portal (the password + code method) and for
  clearing a lock (below).
- **Revealing masked amounts** (the eye icon on the Finance page) now asks
  for your Finance PIN too, instead of the main authenticator code —
  administrator only; every other role that can reveal amounts keeps using
  the authenticator code exactly as before.
- **Three wrong PINs (or fingerprint checks) in a row** locks the whole
  Finance portal, exactly like three wrong tries on any other method
  always has — same shared streak, same immediate alert to you. The
  difference: the lock screen itself now offers a way back in for the
  administrator, right there — enter your main authenticator app code and
  it clears the lock and lets you straight back in, instead of having to
  go to Settings → Team → Finance security first (that page's **Clear
  lock** button still works too, exactly as before).

**Worth knowing plainly:** a single PIN, or a single fingerprint check, is
inherently a lower bar than the two-factor methods everywhere else in this
app (password + code, or fingerprint + PIN together) — that trade-off is
deliberate and was asked for specifically, in exchange for speed on the
administrator's own device. The lockout-after-3 and instant alert are what
keep that trade-off from being an open door: a stolen or borrowed device
still can't get further than 3 guesses before everything locks and you're
notified immediately.
