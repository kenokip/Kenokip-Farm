# Dependency security, upgrades and maintenance (L5) — report

December 2026. Branch `claude/poultry-repo-review-4mngt6`. Nothing deployed.
Staging comes first, then production only after the owner approves (section 10).

## 1. Dependency inventory

The app has four kinds of dependencies.

**A. Server (Cloud Functions, `functions/`).** These are deployed to Firebase.

| Package | Before | After | Why it's there |
| --- | --- | --- | --- |
| firebase-admin | 12.7.0 | **13.10.0** | Firestore, Auth, Storage and Messaging from the server |
| firebase-functions | 6.6.0 (`^6.1.0`) | 6.6.0 (`^6.6.0`) | Function triggers (v2 API only) |
| @google-cloud/firestore | 7.11.6 | 7.11.6 | Daily Firestore export (`v1.FirestoreAdminClient`). Must match the copy inside firebase-admin; there is one shared copy. |
| nodemailer | 6.10.1 | **10.6.8** | Summary and alert emails through Gmail |
| @simplewebauthn/server | 13.2.2 | **13.3.3** | Fingerprint / Face unlock (passkeys) |
| node-fetch | 2.7.0 | 2.7.0 | Calls to M-Pesa (Daraja), IntaSend, SendGrid, Africa's Talking and the map lookup |
| dotenv | 16.6.1 (production) | 16.6.1 (**development only**) | Only the local helper scripts (`registerC2BUrls.js`, `test-*.js`) use it. It is no longer deployed. |
| Node.js runtime | `engines` said 20; `firebase.json` said `nodejs22` | **22 in both** | Node 20 reached end of life in April 2026. Deployed functions already ran on 22 because `firebase.json` wins. |

The server packages include 274 others underneath them. The vulnerable ones are in section 2.

**B. Browser libraries.** The app serves these itself from `js/`, and `js/VENDORED.json` records where each came from.

| File | Before | After | Use |
| --- | --- | --- | --- |
| `js/jspdf.umd.min.js` | jsPDF 2.5.1 (2022) | **jsPDF 4.2.1** | PDF payslips and reports, loaded only when needed |
| `js/xlsx.mini.min.js` | SheetJS 0.18.5 | 0.18.5 (kept, see section 4) | Excel export, writing only |
| `js/qrcode-lib.js` | First-party | First-party | QR codes on documents, **and now the authenticator setup** |
| `js/welcome-intro.js` | First-party | First-party | Sector intro films |

**C. Loaded from other sites.**

| What | Before | After |
| --- | --- | --- |
| Firebase JS SDK (compat) from `www.gstatic.com/firebasejs/10.14.1/` | 10.14.1 | 10.14.1 (kept, see section 4). Every page uses the same pinned version, and a check enforces it. |
| qrcodejs 1.0.0 from **cdnjs.cloudflare.com**, falling back to **cdn.jsdelivr.net** | Loaded at run time to draw the 2-step sign-in QR | **Removed** (see section 2, B1) |
| Google Fonts | Stylesheet and fonts | Unchanged. These are not scripts. |

**D. Test tools and CI (`tests/`, `.github/`).** These are never shipped.

| Package or action | Before | After |
| --- | --- | --- |
| playwright | `^1.48.0`, no lockfile | Locked at 1.66.1 |
| firebase-tools (emulators) | `^15.0.0`, no lockfile | Locked at 15.40.0 |
| firebase (client, for rules tests) | `^11.0.0` | Locked at 11.10.0 |
| @firebase/rules-unit-testing | `^4.0.1` | Locked at 4.0.1 |
| `tests/package-lock.json` | **Missing**, so CI ran `npm install` and got whatever was newest | **Added**, and CI uses `npm ci` |
| GitHub Actions | checkout@v5, setup-node@v5, setup-java@v5, cache@v4, upload-artifact@v4 | Same, plus dependency-review-action@v4. Dependabot now keeps them current. |

**Findings by category**

- **Outdated:**
  - firebase-admin was 12, and the latest is 14.
  - nodemailer was 6, and the latest is 10.
  - jsPDF was 2.5, and the latest is 4.2.
  - The Firebase JS SDK is 10.14, and the latest is 13.5.
  - firebase-functions is 6, and the latest is 7.
- **Deprecated or unmaintained:**
  - qrcodejs had no release since 2012. It has been removed.
  - The firebase-functions 6 line has had no release since October 2025.
  - The firebase-admin 13 line has had no release since May 2026.
  - SheetJS publishes no new versions to npm; 0.18.5 is its last one there.
  - The Node 20 setting has been updated.
- **Duplicates:**
  - `@google-cloud/firestore` has a single shared copy. This was checked.
  - `uuid` has several copies inside the Google libraries.
  - The rules-test client is Firebase 11 while the app uses 10.14. This is harmless: tests only.
- **Unnecessary:**
  - dotenv in the deployed functions. It is now development-only.
  - qrcodejs. It is now removed.
  - node-fetch could be replaced by Node's own `fetch`. That's planned; see section 4.
- **Incompatible versions:** the Node version in `functions/package.json` (20) disagreed with `firebase.json` (22). It has been fixed.
- **Unnecessary risk:**
  - The authenticator QR script came from outside CDNs with no integrity check (B1).
  - The test packages had no lockfile.
  - The security policy for the website still allowed scripts from cdnjs and jsDelivr. They have been removed from the list.

## 2. Vulnerabilities discovered

Sources:
- `npm audit` run on 20 December 2026;
- the same audit run on each browser library's npm package, at its exact version;
- reading the code.

**Server (`functions/`): 18 before (2 critical, 4 high, 11 moderate, 1 low).**

| Package | Installed | Severity | Advisory, in short | Fixed in | Action |
| --- | --- | --- | --- | --- | --- |
| proxy-addr | 2.0.7 | **critical** | IP spoofing through IPv4-mapped IPv6 addresses | 2.0.8 | Updated (via express) |
| websocket-driver | 0.7.5 | **critical** + 7 high | Several denial-of-service and message-corruption flaws | 0.8.3 | Updated (via firebase-admin's database client) |
| node-forge | 1.4.0 | **high** (×7) and more | RSA signature forgery, PKCS#12 MAC forgery, certificate-chain bypasses, ReDoS | 1.4.5 | Updated in group 1, then **removed entirely**: firebase-admin 13 no longer needs it |
| @grpc/grpc-js | 1.14.4 | **high** | `getAuthContext` could return unauthorised certificates | 1.14.7 | Updated |
| body-parser | 1.20.6 | **high** | Denial of service from bytes after a compressed body | 1.20.9 | Updated |
| nodemailer | 6.10.1 | **high** (×6), moderate (×17), low | SMTP command injection, email to an unintended domain, arbitrary file read, TLS check missing on OAuth token fetch, address-parser denial of service | 10.1.4+ | **Upgraded to 10.6.8** |
| fast-xml-parser | 5.11.1 | moderate | Quadratic-time denial of service | 5.12.1+ | Updated |
| qs | 6.15.3 | moderate | Array-limit bypass, denial of service | 6.16.x | Updated (express 4.22.3) |
| semver | 7.8.5 | moderate | ReDoS in range parsing | 7.8.6+ | Updated |
| @simplewebauthn/server | 13.2.2 | low | Attestation certificates not fully checked against a trust anchor | 13.3.2+ | **Upgraded to 13.3.3** |
| uuid (inside Google libraries) | 9.0.1 and 10.0.0 | moderate | Missing bounds check in v3/v5/v6 *when a buffer is passed* | 11.1.1 | 10.0.0 gone with firebase-admin 13; 9.0.1 **kept** (see section 7) |

**Browser.**

| ID | Package | Severity | Advisory, in short | Action |
| --- | --- | --- | --- | --- |
| B1 | qrcodejs 1.0.0, loaded from cdnjs and jsDelivr | **high (design)** | The script that draws the **2-step sign-in secret** as a QR came from two outside sites, with no integrity check and no maintenance since 2012. A changed file on either CDN could have read every new authenticator secret. | **Removed.** The QR is now drawn by the app's own `js/qrcode-lib.js`, already loaded with the page. It was checked by decoding the generated QR back to the exact `otpauth://` address. |
| B2 | jsPDF 2.5.1 | **critical** (×2), **high** (×9), moderate (×4) | HTML injection in new-window output; PDF and JavaScript injection in AcroForm and `addJS`; local file inclusion (Node build only); ReDoS and denial of service from crafted images (GIF, BMP, PNG); XMP metadata injection | **Upgraded to 4.2.1**, which has no known advisories |
| B3 | SheetJS 0.18.5 | high (×2) | Prototype pollution and ReDoS **when reading** a crafted spreadsheet | **Kept.** The app only writes workbooks and never reads uploaded spreadsheets (see section 4). |
| B4 | Firebase JS SDK 10.14.1 | npm reports high and moderate | All are in `undici` and `@grpc/grpc-js`, which only the SDK's **Node.js** build uses | **Kept.** The browser files the app loads don't contain them. |

**Test tools (`tests/`).** These are never deployed. Counted after the lockfile was created: 20, of which 0 are critical.
- The high ones are in `@grpc/grpc-js` (through the Firebase client) and `tar` (through firebase-tools). The rest are moderate.
- They run only in CI and on a developer's computer, against the local emulator, and they handle no real data.

## 3. Packages upgraded

Done in groups. The full test suite ran after each group.
1. **Group 1: transitive security fixes, no major version change.** proxy-addr, websocket-driver, node-forge, grpc-js, body-parser, fast-xml-parser, semver and qs, plus SimpleWebAuthn 13.3.3. Applied with `npm audit fix`, never `--force`.
2. **Group 2: nodemailer 6 → 10.** The changelog for 7, 8, 9 and 10 was read; see section 5.
3. **Group 3:**
   - firebase-admin 12.7 → 13.10. This is the latest version that keeps the `admin.auth()` / `admin.firestore()` API the code uses.
   - Express 4.22.3, which fixes qs.
   - Node 22 in `engines`.
   - dotenv moved to development dependencies.
4. **Group 4: browser.**
   - jsPDF 4.2.1, copied byte for byte from the npm package; its checksum is in `js/VENDORED.json`.
   - The authenticator QR is drawn locally.
   - The cdnjs and jsDelivr entries were removed from the website security policy (`netlify.toml`). That policy is still in report-only mode.
   - The service worker cache was bumped to v132, so phones pick up the new files.
5. **Group 5: test tools.** Added `tests/package-lock.json` and switched CI to `npm ci`.

## 4. Packages kept on purpose

| Package | Kept at | Why | Plan |
| --- | --- | --- | --- |
| **firebase-admin 14** | 13.10 | Version 14 **removes** the `admin.auth()`, `admin.firestore()`, `admin.storage()` and `admin.messaging()` style API. Tested: they are `undefined` in 14.7. The server uses it in more than 100 places, including payroll, payments and backups. | A separate phase: move to `getAuth()` / `getFirestore()` etc., then admin 14 + firestore 9 + storage 8. That also clears the uuid finding. |
| **firebase-functions 7** | 6.6 | Version 7 runs webhooks (`onRequest`) on **Express 5**. The M-Pesa C2B, STK and B2C callbacks and the IntaSend webhooks would need re-testing against Safaricom's sandbox. Our code uses only the v2 API, so the rest is ready. | Same separate phase, with sandbox testing of every webhook. |
| @google-cloud/firestore 9 | 7.11.6 | Must match firebase-admin's own copy (one shared copy today). Version 9 needs admin 14. | With admin 14. |
| node-fetch | 2.7.0 | No known vulnerability, and v2 still gets fixes. Replacing it would change every payment call (M-Pesa, IntaSend), which can't be checked end to end without the providers' sandboxes. | Move to Node's own `fetch` in the same phase as the webhook re-test. |
| **SheetJS (xlsx)** | 0.18.5 | Both advisories are in *reading* spreadsheets (`XLSX.read`). The app only calls `book_new`, `aoa_to_sheet`, `book_append_sheet` and `write`, so the flawed code is never reached. Newer versions are only on SheetJS's own site, not npm. | Replace if the app ever needs to import spreadsheets. Dependabot can't track it. |
| **Firebase JS SDK** | 10.14.1 | Three major versions behind (latest 13.5.1), but there is no advisory for the browser build. Upgrading changes the client for every screen (sign-in, 2-step sign-in, Firestore, Storage, messaging, App Check) and needs the compat build to still exist. That is too much to fold into a security patch. | A separate, staged phase: 10 → 11 → 12 on the test copy, with the full suite plus a manual pass. |
| firebase-tools 16 (tests) | 15.40 | 16.0.0 was released on 16 December 2026, four days ago. It clears most test-tool findings. | Accept Dependabot's pull request once it's a few weeks old. |
| GitHub Actions | Version tags (`@v5`) | Pinning to commit hashes was not done this round. | Optional: Dependabot can keep hash pins up to date. |

## 5. Breaking changes addressed

- **nodemailer 7 → 10:**
  - 7: SES transport changed. *Not used.*
  - 8: error code `NoAuth` renamed to `ENOAUTH`. *Not referenced.*
  - 9: TLS certificates are now checked for fetched content and OAuth tokens. *Gmail's certificates are valid; this is a safety gain.*
  - 10: needs Node 20+. *The runtime is Node 22.*
  - Our only use is `createTransport({ service:'gmail', auth })` and `sendMail`, and that API is unchanged.
- **firebase-admin 12 → 13:**
  - Node 18+ required. *Done.*
  - The legacy messaging calls `sendToDevice`, `sendMulticast` and `sendAll` were removed. *The code already uses `sendEachForMulticast`.*
  - Every call the code makes was checked: `auth().getUser`, `createUser`, `updateUser`, `setCustomUserClaims`, `revokeRefreshTokens`, `generatePasswordResetLink`, `getUserByEmail`, `firestore.FieldValue.*`, `storage().bucket` and `messaging().sendEachForMulticast`.
  - `functions/index.js` loads and all 159 functions are defined.
- **jsPDF 2.5 → 4.2:**
  - The 3.x changes (IE11 dropped, `html()` changes) and 4.x changes (Node build's file access restricted) don't affect the browser build.
  - Every call the app makes was checked in a real browser: `text`, `setFont`, `setTextColor`, `roundedRect`, `rect`, `addImage`, `splitTextToSize`, `addPage`, `getNumberOfPages`, `autoPrint`, `output('bloburl')` and `save`.
- **`loadScriptOnce` (app):** fixed an existing hang. Asking again for a library that had already loaded could wait for a load event that never came. It is now used only for the app's own `js/` files.

## 6. Build and test results

- **Full suite** (`cd tests && node run-all.js --rules`): **832 checks, all pass.**
  - Before the upgrades it was 821 checks, all passing, on the old packages.
  - The 11 new checks are in `e2e/pdf.test.js`. They cover:
    - the monthly report and payroll report PDFs (real `%PDF` files, with pages and the emblem image);
    - every jsPDF call the app uses;
    - the Excel workbook download;
    - the local authenticator QR;
    - no script from a public CDN;
    - no outside request during exports.
  - The 328 emulator checks run the real server code on the upgraded firebase-admin against the Firestore emulator. They cover rules, backup and restore.
- **Clean install** (as CI does it, in a fresh folder):
  - `functions`: `npm ci --ignore-scripts` ✔
  - `npm audit --omit=dev --audit-level=high` ✔ (0 high or critical)
  - `require('./index.js')` ✔
  - `tests`: `npm ci` ✔
  - `npm audit --audit-level=critical` ✔
- **Browser libraries:** `node tools/check-vendored.js` ✔. Every `js/` file matches its recorded checksum, the pages load scripts only from this site or the pinned Firebase SDK, and all pages use one SDK version.
- **QR check:** the new authenticator QR was decoded with an independent decoder (jsQR) and matches the `otpauth://` address exactly.
- **Build:** the website has no build step (static files on Netlify), so there is nothing to compile. Checked instead: the app's JavaScript parses, the service worker cache was bumped, and Netlify publishes the same files.

## 7. Remaining vulnerabilities

| Where | What | Severity | Why it's acceptable for now |
| --- | --- | --- | --- |
| Server | `uuid` 9.0.1 inside gaxios, google-gax and teeny-request. npm counts it 8–9 times through the packages above it. | moderate | The flaw is only in `v3`/`v5`/`v6` **when a buffer is passed in**. Checked in the installed code: these libraries only call `uuid.v4()` with no buffer. It goes away with firebase-admin 14 (section 4). |
| Browser | SheetJS 0.18.5 | high (when reading files) | The app never reads spreadsheets (section 4). |
| Browser | Firebase JS SDK 10.14.1 | none for the browser | Kept for stability (section 4). |
| Test tools | grpc-js, tar, glob, minimatch, OpenTelemetry, uuid (in firebase-tools and the Firebase test client) | high and moderate; 0 critical | CI and developer use only, never deployed. Cleared by firebase-tools 16 and Firebase 12/13 test clients when Dependabot proposes them. |

Nothing above is described as fixed unless the audit after the change shows it gone.

## 8. GitHub automation configured

- **`.github/dependabot.yml`:**
  - Weekly pull requests for `functions/` and `tests/`, and monthly for GitHub Actions.
  - Minor and patch updates come grouped; majors come one per pull request.
  - The majors that need code changes first (firebase-admin 14, firebase-functions 7, firestore 9, node-fetch 3) are held back until their planned phase.
  - Dependabot never merges or deploys. Each pull request runs the full test suite and waits for you.
- **`.github/workflows/dependencies.yml`** (new):
  - On pull requests, GitHub's **dependency review** blocks a change that adds a package with a high or critical vulnerability.
  - On pushes, pull requests and every Monday:
    - `npm ci --ignore-scripts`, which also fails if a lockfile doesn't match `package.json`;
    - `npm audit --omit=dev --audit-level=high` for the deployed server packages;
    - `npm audit --audit-level=critical` for the test tools;
    - the server loads;
    - `tools/check-vendored.js`.
- **`.github/workflows/tests.yml`:** installs the test tools with `npm ci` from the new lockfile, and the emulator cache key follows the lockfile.
- **Secret scanning and push protection:** already **on** for the repository (checked). GitGuardian also scans each pull request.
- **Not configurable from here (owner step):**
  - **Dependabot alerts** and **Dependabot security updates** are off.
  - The session's GitHub app isn't allowed to change repository security settings (403), so you need to switch these on (section 10).
- **Production safety:**
  - Nothing in CI deploys.
  - Netlify publishes only `main`, after a merge.
  - Functions and rules only change when you run `firebase deploy`.
  - So an unreviewed upgrade can't reach production.

**Reviewing a new third-party package before adding it:**
- Is it maintained, with a release in the last year?
- Is it widely used?
- Does `npm audit` show anything?
- Which licence?
- How many packages does it pull in?
- Could we do without it?

Browser libraries go in `js/` with their version and checksum in `js/VENDORED.json`, never on a CDN.

## 9. Staging deployment status

**Not deployed yet.** It needs you to run these on your computer:

```
git fetch origin
git checkout claude/poultry-repo-review-4mngt6
git pull
cd functions
npm ci
cd ..
firebase deploy --project kenokip-farm-staging-5c97d --only functions
node tools/check-deployed.js --project kenokip-farm-staging-5c97d
git push origin origin/claude/poultry-repo-review-4mngt6:refs/heads/staging
```

The `check-deployed` step should show 159, MATCH. The last command updates the test web address.

**Checks on the test copy** (made-up data only):
1. **Sign-in:**
   - Sign in and out, and reset a password.
   - Set up the **authenticator app**: the QR appears, your phone scans it, and the 6-digit code is accepted.
2. **Records:**
   - Add and edit eggs, feed and an animal.
   - Photo upload works.
   - Payroll: open a payslip and **download its PDF**.
   - **Excel export** works.
3. **Backup:** run a backup, then open the restore preview.
4. **Employee directory:** edit someone, and check the history entry.
5. **Phone:** open the app on your phone.

**Not checkable on the test copy:**
- **Email sending** and the **M-Pesa / IntaSend webhooks**: the test copy has placeholder secrets.
- Their code didn't change. For webhooks the only change is the express and body-parser security update. For email it's nodemailer, whose API we use the same way.
- After production deploy, check: one summary email arrives, and the next M-Pesa payment appears.

## 10. Production deployment requirements

1. Merge the pull request (when opened), after the test copy checks pass.
2. **Your approval**, then on your computer:
   ```
   git checkout main
   git pull origin main
   cd functions
   npm ci
   cd ..
   firebase deploy --project kenokip-farm --only functions
   node tools/check-deployed.js --project kenokip-farm
   ```
   Rules didn't change. The website goes live through Netlify when merged.
3. After deploying:
   - Reload the app on your phone.
   - Download one payslip PDF.
   - Re-scan nothing; existing authenticators keep working, since only the QR drawing changed.
   - Confirm one email and one M-Pesa payment come through.
4. **Rollback.** Functions:
   ```
   git checkout e54fdc7 -- functions
   cd functions
   npm ci
   cd ..
   firebase deploy --project kenokip-farm --only functions
   git checkout HEAD -- functions
   ```
   For the website, use Netlify → Deploys → the previous deploy → *Publish deploy*. No data changes are involved, so nothing else needs undoing.
5. **Turn on in GitHub** (owner, once): Settings → *Code security* → **Dependabot alerts: Enable**, and **Dependabot security updates: Enable**. Secret scanning and push protection are already on.
6. **Maintenance:**
   - Merge Dependabot's grouped minor/patch pull requests when the tests pass (weekly).
   - Look at major-version pull requests one at a time, on the test copy first.
   - Plan the server move (admin 14, functions 7, Node's own `fetch`) and the Firebase JS SDK upgrade as their own phases.
