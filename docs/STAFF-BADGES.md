# Staff ID badges

Team → **Print ID badges** (administrator and co-administrator only).

## What it does

1. Pick team members. People whose access is disabled, or who have left,
   aren't listed and never get a badge.
2. `issueStaffBadges` gives each person a badge record in `staffBadges/{uid}`:
   - their existing employee ID (`KF-EMP-…`, the same number as the
     directory and payroll; one is assigned if missing);
   - a random verification code (144 bits).

   Printing again reuses the same badge. **"Replace lost or old badges"**
   makes a new code, and the old QR code stops working at once.
3. The app lays out credit-card badges (85.6 × 54 mm), front and back side by
   side on A4:
   - front: photo, name, role, employee ID, QR code, emergency number;
   - back: the farm's mission and vision (Settings → About).

## The QR code

It opens `verify.html?t=<code>` on the site that printed the badge, which calls
`verifyStaffBadge`. Anyone can scan it, without signing in. The page shows:

- **Current staff**: photo, name, role and employee ID. That is only what is
  already printed on the badge; never an email or phone number.
- **No longer valid**: the person's access is disabled, they left, their
  account was removed, or the badge was replaced.
- **Not recognised**: the code isn't a badge.

## Security

- Badge codes are readable only by the administrator and co-administrator,
  and only the server writes them (Firestore rules; tested in the emulator).
- Codes can't be guessed. The public endpoint refuses malformed codes before
  reading the database, is never cached, and runs at most 5 instances.
- App Check: `verify.html` sends a token once a site key is set. The function
  logs whether each check carried a valid token, and refuses unverified checks
  only when `ENFORCE_APP_CHECK_PAGES=true`
  ([APP-CHECK-AND-API-KEY.md](APP-CHECK-AND-API-KEY.md)).
- A badge printed on the test copy points at the test copy and is checked
  against the test project. Only hand out badges printed on the real site.

## Staging check (before production)

1. Deploy the functions and rules to staging. Merge into `staging` so Netlify
   builds the staging site.
2. On the test copy, Team → Print ID badges → choose two made-up people →
   Create. Print to PDF and look at both sides.
3. Scan a QR code with a phone: it shows **Current staff**.
4. Replace that person's badge. The old QR code shows **No longer valid**; the
   new one is current.
5. Disable a made-up person's access. Their badge shows **No longer valid**.
6. Sign in as an employee: there is no Print ID badges button, and the badge
   codes can't be read.

## Tests

- `tests/unit/badges.test.js`: server logic and App Check handling.
- `tests/e2e/badges.test.js`: the Team screen, badge layout and printing.
- `tests/rules/staffdir.test.mjs`: who can read and write `staffBadges`.
