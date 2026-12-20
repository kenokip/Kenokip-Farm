# Kenokip Farm documentation

Step-by-step guides for setting up and running Kenokip Farm. Start with
**Getting set up**, then pick the features you want to turn on.

> Code comments and error messages refer to these guides by file name
> (for example "see SETUP-B2C.md"). Every guide keeps its original name,
> so you can find it in the lists below.

## Start here

| Guide | What it covers |
| --- | --- |
| [OPERATIONS.md](OPERATIONS.md) | Putting updates live, who can do what, how data is protected, backups and recovery, what to do when something goes wrong |
| [ARCHITECTURE-REVIEW.md](ARCHITECTURE-REVIEW.md) | December 2026 infrastructure and security review: findings by severity, proposed architecture, roles, backup plan, roadmap and costs |
| [AUDIT.md](AUDIT.md) | The December 2026 platform review: problems found, what was changed in each phase, how it was tested, what is still open |
| [../tests/README.md](../tests/README.md) | Running the automated checks before a change goes live |
| [PHASE-2B-REPORT.md](PHASE-2B-REPORT.md) | Phase 2B: staging, backups and restore, API key, App Check, 2-step sign-in; owner actions, deploy and rollback |
| [BACKUP-DR-REPORT.md](BACKUP-DR-REPORT.md) | Backup and disaster recovery: audit, what was built and tested, owner steps, remaining risks |
| [RECOVERY.md](RECOVERY.md) | Point-in-time recovery, daily export, *Restore everything* and its checks, alerts, staging drill, protecting backups, compromised accounts |
| [MFA.md](MFA.md) | 2-step sign-in: who it covers, rollout plan, recovery after a lost phone |
| [ACCOUNT-SECURITY-REPORT.md](ACCOUNT-SECURITY-REPORT.md) | MFA and account security: assessment, what was built, tests, deployment status, owner steps, risks |
| [EMPLOYEE-DIRECTORY-REPORT.md](EMPLOYEE-DIRECTORY-REPORT.md) | Employee directory: profiles, private and emergency contacts, departments, supervisors, who sees what, history, tests, owner steps |
| [DEPENDENCY-REPORT.md](DEPENDENCY-REPORT.md) | Dependencies: inventory, vulnerabilities found and fixed, what was kept and why, Dependabot and CI checks, upgrade and rollback steps |
| [REGION-REPORT.md](REGION-REPORT.md) | Cloud Functions regions: inventory, data locations, region comparison, duplicate protection, migration plan, staging tests, owner steps |
| [FUNCTION-INVENTORY.md](FUNCTION-INVENTORY.md) | Every Cloud Function with its region, trigger, memory, timeout and retries (generated from the code) |
| [drills/AUTH-DRILL.md](drills/AUTH-DRILL.md) | Sign-in security drill on the test copy (the 10 checks) |
| [APP-CHECK-AND-API-KEY.md](APP-CHECK-AND-API-KEY.md) | Restricting the web API key; App Check monitoring and enforcement plan |
| [APPCHECK-REPORT.md](APPCHECK-REPORT.md) | App Check (H5): assessment, services covered, status per service, owner actions |
| [STAFF-BADGES.md](STAFF-BADGES.md) | Staff ID badges: printing, QR verification, security, staging check |
| [PLAN-NEXT.md](PLAN-NEXT.md) | Plan for the remaining findings: dependencies, contact privacy, CSP, per-record collections, functions region |

## Getting set up

| Guide | What it covers |
| --- | --- |
| [SETUP-ROLES.md](setup/SETUP-ROLES.md) | Logins, roles (Administrator, Co-Administrator, team), and Finance approvals |
| [SETUP-SECURITY.md](setup/SETUP-SECURITY.md) | Finance portal security: fingerprint/Face unlock, PIN, lockout and alerts, webhook secret |
| [SETUP-STAGING.md](setup/SETUP-STAGING.md) | The test copy: a separate Firebase project and web address for trying changes safely |
| [HOW-TO-FARM-SETUP-AND-CROPS.md](guides/HOW-TO-FARM-SETUP-AND-CROPS.md) | The Farm Setup picker, Crops, and Horses |
| [HOW-TO-SECTOR-SWITCHER.md](guides/HOW-TO-SECTOR-SWITCHER.md) | Switching between Poultry, Livestock and Crops |
| [HOW-TO-ADD-OTHER-LIVESTOCK.md](guides/HOW-TO-ADD-OTHER-LIVESTOCK.md) | Dairy cattle, goats & sheep, pigs, rabbits and horses |

## M-Pesa and payments

| Guide | What it covers |
| --- | --- |
| [SETUP-MPESA.md](setup/SETUP-MPESA.md) | Receiving money on the Till: STK Push deposits and automatic payment detection |
| [SETUP-B2C.md](setup/SETUP-B2C.md) | Sending money from the Paybill ("Send via M-Pesa") and the authenticator app |
| [HOW-TO-APPLY-DUAL-ACCOUNT.md](guides/HOW-TO-APPLY-DUAL-ACCOUNT.md) | Using the Till for receiving and the Paybill for sending |
| [HOW-TO-ENABLE-PAYBILL-C2B.md](guides/HOW-TO-ENABLE-PAYBILL-C2B.md) | Detecting direct payments made to the Paybill |
| [SETUP-MPESA-EXTRAS.md](setup/SETUP-MPESA-EXTRAS.md) | Account balance, transaction status and the payment QR code |
| [SETUP-RECEIPTS.md](setup/SETUP-RECEIPTS.md) | Signed receipts, e-signatures and the Activity Statement |

## Notifications, team and sensors

| Guide | What it covers |
| --- | --- |
| [SETUP-PUSH.md](setup/SETUP-PUSH.md) | Push notifications that arrive even when the app is closed |
| [SETUP-BIRTHDAYS.md](setup/SETUP-BIRTHDAYS.md) | Dates of birth, the Birthday PIN, birthday wishes and kudos |
| [SETUP-SENSORS.md](setup/SETUP-SENSORS.md) | The ESP32 poultry-house sensor box, alerts and lights schedule |

## Running the app for other farms

| Guide | What it covers |
| --- | --- |
| [HOW-TO-DEPLOY-FOR-A-NEW-FARM.md](guides/HOW-TO-DEPLOY-FOR-A-NEW-FARM.md) | Setting up a separate copy of the app for another farm |
| [HOW-TO-SELL-INSTALLATIONS.md](guides/HOW-TO-SELL-INSTALLATIONS.md) | Installation orders, payments and license keys |
| [HOW-TO-ORDER-NOTIFICATIONS.md](guides/HOW-TO-ORDER-NOTIFICATIONS.md) | Order notifications (email, SMS, WhatsApp), editing, cancelling and refunds |

## Archive

Older notes kept for reference. They describe past versions and are **not**
current instructions.

| File | Notes |
| --- | --- |
| [SETUPMPESA.md](archive/SETUPMPESA.md) | First M-Pesa guide, replaced by [SETUP-MPESA.md](setup/SETUP-MPESA.md) |
| [HOW-TO-APPLY-THESE-FIXES.md](archive/HOW-TO-APPLY-THESE-FIXES.md) | One-time notes from splitting `index.html` into separate files |

## Screenshots

Images used in the main README are in [`screenshots/`](screenshots/).
