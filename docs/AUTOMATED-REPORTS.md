# Automated reports and farm email

Everything the farm sends by email goes out as **"Kenokip Farm" <info@kenokipfarm.co.ke>**
once the owner saves the settings in **Reports → Automated Reports & Email Settings**.

| Report | Who gets it | When (East Africa Time) | Covers |
|---|---|---|---|
| Daily | Owner only (enock@kenokipfarm.co.ke by default) | Every day at 7:00 pm | That farm day |
| Monthly | Active team members with an email address, each in their own edition | The 1st at 8:00 am | The whole previous calendar month |
| Weekly | Owner only, **off by default** | Monday 7:00 am | The Monday–Sunday just ended |

Monthly editions, which are cut down by role on the server:

- **Full** (owner, co-admin): everything, including finance, expenses and balances.
- **Managers** (supervisor, financial staff): production, inventory, sales. No expenses, net result or balances.
- **Team** (everyone else): a general summary with no money figures.

An edition can be lowered for a person but never raised above their role. Salaries and personal staff details are never in any report.

## Code

- `functions/reportCore.js` holds the pure logic: periods (Nairobi time, month ends, leap years), figures from the farm records, role editions, the HTML email, plain text and the PDF.
- `functions/reports.js` holds the server side:
  - `reportScheduler` runs every 15 minutes and decides what is due from the settings.
  - Duplicate protection lives in `reportDeliveries`.
  - Retries happen at 30, 60 and 90 minutes, then the owner is alerted in the app and by push.
  - Callables: `saveReportSettings`, `getReportRecipients`, `previewReport`, `sendTestReport` (sample data only), `runReportNow` (generate or resend) and `checkEmailSetup` (mailbox login plus SPF, DKIM, DMARC and MX).
- `functions/mailer.js`:
  - every email uses the saved identity and mail server;
  - a send counts as successful only if the mail server **accepted** it;
  - the log stores only a masked address and the server's reply, never report contents.
- `firestore.rules`:
  - `meta/reportSettings`, `meta/reportStatus` and `reportDeliveries` can be read by the owner and co-admin, and are written only by the server;
  - `reportRuns` can't be read or written from the app at all.

Statuses:

- **Accepted by mail server**: the server took the email for delivery.
- **Failed**: will retry.
- **Failed (final)**: no more retries.
- **Not sent**: no email address, or the person is inactive.

SMTP does not report final delivery. Bounces arrive in the info@ inbox.

## Email authentication for kenokipfarm.co.ke (DNS checked 22 Dec 2026)

| Record | Found |
|---|---|
| MX | mx.zoho.com, mx2.zoho.com, mx3.zoho.com (**Zoho Mail**) |
| SPF | `v=spf1 include:zoho.com ~all` |
| DKIM | selector `zmail` (published, 1024-bit RSA) |
| DMARC | `v=DMARC1; p=none; rua=mailto:enock@kenokipfarm.co.ke` (monitoring only) |

**This means mail must be sent through Zoho.** Sending as info@kenokipfarm.co.ke through Gmail would fail SPF and DKIM alignment.

## Setting it up (staging first)

1. In Zoho Mail, for **info@kenokipfarm.co.ke**:
   1. Turn on SMTP access.
   2. Create an **app-specific password** (Settings → Security → App passwords). This is required if 2-step verification is on.
2. On the **staging** project, set the secrets. The names are historic: they hold the Zoho login.
   ```
   firebase use kenokip-farm-staging-5c97d
   firebase functions:secrets:set GMAIL_USER            # type: info@kenokipfarm.co.ke
   firebase functions:secrets:set GMAIL_APP_PASSWORD    # paste the Zoho app password
   ```
   Never put the password in the app, the repository or a chat.
3. Deploy to staging:
   ```
   firebase deploy --only functions:reportScheduler,functions:saveReportSettings,functions:getReportRecipients,functions:previewReport,functions:sendTestReport,functions:runReportNow,functions:checkEmailSetup,functions:dailySummary,functions:weeklySummary,functions:weeklyDigest,firestore:rules
   ```
   If deploy times out with "User code failed to load", run `set FUNCTIONS_DISCOVERY_TIMEOUT=60` (Windows) and try again.
4. In the staging app, open Reports → Automated Reports & Email Settings and set:
   - **Mail server** `smtp.zoho.com`, port **465**. Use `smtppro.zoho.com` for a paid Zoho Workplace organisation account, or `smtp.zoho.eu` / `smtp.zoho.in` if the account is in those regions.
   - Sender **info@kenokipfarm.co.ke**, reply-to **enock@kenokipfarm.co.ke**.

   Then **Save identity** and press **Check email setup**. Every row should be green: login works, sender matches login, SPF, DKIM and DMARC.
5. Press **Send a test (sample data)** on the daily report.
   - Confirm it arrives at enock@kenokipfarm.co.ke.
   - Open "Show original" and check that SPF, DKIM and DMARC all say **PASS**.

   Then send a monthly test to an account that uses info@ as its address, so the second mailbox receives one too. Test emails contain sample figures only.
6. Watch one scheduled 7:00 pm daily report and one monthly report arrive on staging. Delivery history should say "Accepted by mail server".
7. Only then repeat steps 2–4 on production, and save the settings there. Saving them makes the old emails stand down:
   - the 7:30 pm `dailySummary` and Monday `weeklySummary` emails;
   - the whole-team `weeklyDigest`, unless "Also send the team…" is ticked. It no longer carries money figures.

   After a week of good deliveries, the old functions can be deleted:
   `firebase functions:delete dailySummary weeklySummary`.

Other system notifications are unchanged: invites, password resets, payslips, announcements, security and backup alerts. Once settings are saved, they simply come from the farm address.

## Not yet verified

These need real secrets and a deploy, so they could not be checked from the development environment:

- actual delivery to enock@ and info@;
- the scheduler running in Cloud Functions;
- the Zoho login.

Consider moving DMARC to `p=quarantine` once its reports show only Zoho sending.
