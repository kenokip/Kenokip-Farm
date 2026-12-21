# Kenokip Farm — Enterprise UI/UX Redesign Report

*Empowering Innovation with Golden Ideas.*

Date: 21 December 2026 · App version v58 · Service-worker cache `kenokip-farm-v136`

This report covers the visual redesign of the whole Kenokip Farm web app. The
work changes how the app **looks**. It does not change what it **does**:

- No business logic, Firebase data structures, security rules, Cloud Functions,
  authentication, MFA or permission checks were changed.
- Every number on every page still comes from the farm's own records. No
  sample, mock or invented figures and no made-up trends were added.
- The only new stored setting is the light/dark choice. It is kept on the
  device next to the existing language and currency choices, in
  `kenokip-device-prefs`. Nothing about it is written to Firebase.

The four inspiration images (Fresh Olympus, FluxCRM, AgriExpert, Farm-Go)
were used only as cues for mood and density. No layout, artwork or branding
was copied from them. The request mentioned screenshots of the current Sales &
Customers page and the PIN screen, but they were not attached, so the "before"
images were captured from the app itself, running against the test data.

---

## 1. UI/UX audit (before the redesign)

| Area | Finding | Severity |
|---|---|---|
| Theme | Colours were already defined as CSS variables, but the app only followed the phone/computer's system setting. There was no way to choose light or dark in the app. | Medium |
| Brand | The palette was generic green and grey with little gold. The brand slogan appeared nowhere in the app. | Medium |
| Typography | A single font family was used at similar weights, so headings and numbers did not stand out from labels. | Low |
| Sidebar | Flat list of text links with a small active state. Groups were hard to scan and the sync status sat on its own. | Medium |
| Number tiles | The secondary pages (Customers, Payroll, Feed, Eggs, etc.) showed plain tiles with no icon or colour. Some labels started with an emoji, so pages looked different from each other. | Medium |
| Tables | No zebra striping or row hover. Wide tables on phones relied on the page itself scrolling. | Low |
| Forms | Empty required fields with no placeholder were shown in red as soon as the page opened (they matched `:invalid`). | Medium |
| Sign-in | A photo with a basic form. There was no brand message and nothing explaining what the platform covers. | Medium |
| PIN screen | Square keys, small dots and a low-contrast heading. | Low |
| Phones | Number tiles stacked one per row, so the key figures took several screens. The page header wrapped awkwardly. | Medium |
| Modals on phones | Opened as small centred boxes. (A layering problem found during this work is described in §10.) | Low |

## 2. Design system and colour palette

All colours are CSS variables in the token block at the top of `styles.css`.
Every component reads those variables, so the light and dark themes only
redefine that block.

**Brand palette (light)**

| Token | Colour | Use |
|---|---|---|
| Deep forest | `#0B3D2E` | Sidebar, headings, primary surfaces, browser theme colour |
| Emerald | `#167A56` | Main buttons, positive values, finance |
| Fresh green | `#2D6A4F` | Secondary brand |
| Golden | `#E9B949` | Active markers, highlights, the slogan, PIN dots |
| Warm ivory | `#F5F7F2` | Page background |
| White | `#FFFFFF` | Cards |
| Deep navy | `#19324A` | Team and administration accents |

**Sector accents.** These are used only for icons, small markers and charts,
never for large areas.

| Sector | Colour |
|---|---|
| Poultry | amber `#C97A12` |
| Dairy | blue `#2F6FB0` |
| Horses | brown `#8B5A3C` |
| Goats / sheep | purple `#7656A3` |
| Finance | emerald `#167A56` |
| Health | coral `#D4513F` |
| Crops | leaf `#4E8A24` |
| Pigs | rose `#B4577A` |

When a sector is selected, the app sets `data-sector` on the page. The
`--sector` variable then takes that sector's colour, which tints the active
markers.

**Dark palette.** This is a designed palette, not an inversion: charcoal and
deep-forest surfaces (`#0C1210`, `#131C18`), soft light text (`#E8EFEA`) and a
brighter emerald (`#3DBE88`) so buttons stay readable.

**Type.** Inter (400–700) for body text and numbers, with tabular figures in
tables. Manrope (500–800) for headings and large figures. Both load from
Google Fonts, which the current Content Security Policy already allows.

**Shape and depth.** Corner radius is 18px for cards and 12px for controls.
There are three soft forest-tinted shadow levels.

## 3. Shared components updated

All of these are in the "ENTERPRISE REDESIGN" section at the end of
`styles.css`. Because they are shared, every page picks them up.

- **Cards:** headings with a divider line and steadier spacing.
- **Number tiles (`statTile`):** each tile now gets an icon and a colour
  picked from its label, plus a thin coloured bar on the left. Examples: an
  expenses tile gets the expenses icon in orange; an eggs tile gets the egg
  icon in amber. Emoji at the start of labels are removed so all pages look
  the same. The figures themselves are unchanged.
- **Dashboard KPI cards:** a colour tone per card.
- **Buttons:** emerald gradient for primary buttons, with clear hover,
  pressed and disabled states.
- **Forms:**
  - custom select arrow and file input styling;
  - stronger focus rings;
  - error styling only appears after the user has interacted with a field
    (`:user-invalid`), so an untouched empty form no longer shows red.
- **Tables:** zebra rows, row hover and tabular numbers. The `.table-wrap`
  container now scrolls sideways on its own on narrow screens.
- **Pills, tabs, empty states, loading skeletons and toasts:** restyled to
  match.
- **Modals:** blurred backdrop. On phones they open as a bottom sheet.
- **Charts:** the existing chart code is unchanged. The series colours now
  come from the brand palette.
- **Motion:** a short fade-in when a page opens. Everything follows the
  device's "reduce motion" setting.

## 4. Navigation

- **Sidebar:**
  - forest gradient;
  - a gold bar marks the active page;
  - each menu item has a 28px icon chip in its sector colour;
  - groups are clearly separated.
- **Sidebar footer:** account, sync status and a new light/dark switch on one
  row.
- **Top bar:** a thin gold accent line, clearer page titles and a restyled
  search box.
- **Page sub-tabs** (for example the Settings sections) are now pill
  buttons.
- **Phone tab bar:** floats with a blurred background. The menu drawer keeps
  the same structure.
- **Navigation logic** (`NAV_GROUPS`, permissions and which roles see which
  pages) is unchanged.

## 5. Application pages

All 33 page keys were opened and checked on desktop (1440px, light and dark)
and on a phone (390px):

about, attendance, breeding, careers, contact, crops, customers, directory,
duties, eggs, expenses, feed, finance, flock, health, income, inventory,
leave, livestock, messages, mypay, overview, payroll, performance,
production, reports, sector, sensors, settings, signoffs, suppliers, team,
trash.

There were no script errors on any page. Most pages were updated through the
shared components above rather than one by one. That keeps the logic of each
page untouched.

Two pages fall back to other pages in the test data because it is
poultry-only: livestock and crops show the sensors page, and mypay shows
reports for the administrator account. Those two cases use the same shared
components as everything else.

## 6. Sign-in and authentication

- **Brand panel**, which replaces the photo panel:
  - the Kenokip Farm crest and name;
  - the slogan "Empowering Innovation with **Golden Ideas.**";
  - the location (Kericho County, Kenya);
  - the areas the platform covers (poultry, dairy, horses, goats, finance,
    team);
  - a quote from the founder.
- **Forms:** the sign-in, forgot-password and reset forms have new styling
  only. Their fields, checks and sign-in flow are exactly as before.
- **PIN screen** (finance and other protected areas): round keys, gold dots
  and a clearer heading. It is more compact on phones so the keypad stays
  above the tab bar.
- **Security behaviour:** MFA, step-up checks, PIN lock-out, session limits
  and recovery all work as before. The automated MFA, step-up and recovery
  tests still pass (§10).

## 7. Light and dark themes

- **Settings → Appearance** offers three choices: Match device (the default,
  which is the old behaviour), Light and Dark. Each choice shows a small
  preview swatch.
- **Sidebar switch:** a sun/moon button flips between light and dark.
- **Where it is saved:** on the device only, in `kenokip-device-prefs`, the
  same place the language and currency choices live.
- **No flash on load:** a small inline script in `index.html` applies the
  saved choice before the first paint, so the page never flashes the wrong
  theme.
- **Browser colour:** the browser theme colour and the PWA manifest now use
  `#0B3D2E`.

## 8. Responsive layouts

- **Desktop (≥1100px):** full sidebar with grids of up to 4 tiles.
- **Tablet:** the sidebar becomes a drawer and grids drop to 2–3 columns.
- **Phone (≤640px):**
  - number tiles sit 2 per row (1 per row under 380px);
  - the page header no longer wraps;
  - floating tab bar;
  - modals open as bottom sheets;
  - wide tables scroll sideways inside their card.
- **Automated check:** the existing device test opens every page at phone,
  tablet and laptop sizes. It found no sideways page overflow and no script
  errors.

## 9. Screenshots

All images are in `docs/screenshots/`. Phone images are 390px wide. Desktop
images were captured at 1440px wide and scaled to 1280px.

| Page | Light | Dark | Phone |
|---|---|---|---|
| Dashboard | `redesign-overview-desktop-light.jpg` | `redesign-overview-desktop-dark.jpg` | `redesign-overview-phone.jpg` |
| Sales & Customers | `redesign-customers-desktop-light.jpg` | `redesign-customers-desktop-dark.jpg` | `redesign-customers-phone.jpg` |
| Eggs | `redesign-eggs-desktop-light.jpg` | | |
| Payroll | | `redesign-payroll-desktop-dark.jpg` | |
| Team | | | `redesign-team-phone.jpg` |
| Sign-in | `redesign-signin-desktop.jpg` | | `redesign-signin-phone.jpg` |
| Finance PIN | `redesign-finance-pin-desktop.jpg` | | `redesign-finance-pin-phone.jpg` |

**Before, for comparison:**

- `redesign-before-overview-desktop.jpg`
- `redesign-before-customers-desktop.jpg`
- `redesign-before-signin-desktop.jpg`
- `redesign-before-finance-pin-desktop.jpg`

All screenshots use the test data (the fake Firebase in `tests/e2e/`), not
live farm data.

## 10. Automated test results

**Command:** `cd tests && npm test`, which runs the unit tests and the
browser end-to-end tests against a local copy of the app with fake Firebase.

**Result:** all checks passed (exit code 0).

**Unit tests:**

| Suite | Checks |
|---|---|
| merge | 10 |
| webhooks | 24 |
| change log | 15 |
| staging | 12 |
| 2-step | 26 |
| account security | 43 |
| App Check | 30 |
| push guard | 10 |
| backup scope | 3 |
| employee directory | 55 |
| badges | 25 |
| regions | 28 |

**Browser tests:**

| Suite | Checks |
|---|---|
| saving | 11 |
| saving-reopen | 1 |
| features | 18 |
| animals | 22 |
| money-move | 16 |
| business | 16 |
| employees | 17 |
| directory | 49 |
| shifts | 15 |
| sectors | 23 |
| reports | 10 |
| pdf | 11 |
| devices | every page at 3 sizes |
| payments | 29 |
| staff-settings | 9 |
| recovery | 13 |
| mfa | 16 |
| stepup | 34 |
| badges | 12 |
| **theme (new)** | **11** |

**New test** (`tests/e2e/theme.test.js`) checks that:

- the default follows the device;
- Settings shows the three choices and marks the current one;
- choosing Dark saves it and changes the colours;
- Dark is already applied when the page first loads after a reload;
- the sidebar switch flips the theme and saves it;
- "Match device" clears the saved choice;
- there are no script errors.

**Problems found by the tests and fixed during the redesign:**

1. On phones, the floating tab bar covered the Save button of bottom-sheet
   modals. The money-move, employees, directory and shifts tests caught
   this. Fix: modals now sit above the tab bar.
2. The page fade-in used a `transform`. That trapped the full-screen PIN
   screen inside the page. Fix: the fade-in is now opacity only.
3. The fade-in kept a "fill" state, which put the search bar on top of the
   PIN screen. Fix: the fill was removed.

**Not run:** the Firestore/Storage rules emulator tests (`npm run test:all`).
They need Java, which this environment does not have. No rules files were
changed, so their result should be the same as before. It is still worth
running them in CI or on a computer with Java.

## 11. Accessibility and performance

**Accessibility**

- **Text contrast** (WCAG 2.1 AA, which needs 4.5:1 for normal text):

| Pair | Contrast |
|---|---|
| Main text on page background | 15.8 : 1 |
| Secondary text on cards | 7.5 : 1 |
| Muted text on cards / background | 5.0 : 1 / 4.9 : 1 |
| White on emerald buttons | 5.3 : 1 |
| Gold on forest (sidebar marker, slogan) | 6.7 : 1 |
| Warning pill text | 5.3 : 1 |
| Error pill text | 5.1 : 1 |
| Dark mode: main / secondary / muted text | 14.9 / 8.4 / 4.7 : 1 |
| Dark mode: button text | 8.0 : 1 |

  During the review, the muted, warning and error text colours in light mode
  were found to be just under 4.5:1. They were darkened slightly
  (`--ink-3`, `--warn`, `--bad`) to meet AA.
- **Focus:** a visible focus ring on every button, link and field, in both
  themes.
- **Theme buttons:** they use `aria-pressed`. The sidebar switch has an
  `aria-label`.
- **Icons:** tile icons are decorative (`aria-hidden`), so screen readers
  still read the label and the figure.
- **Motion:** page and card animations stop when the device asks for
  reduced motion.
- **Touch targets:** at least 40px on phones; PIN keys are larger.
- **Still to do:** a full screen-reader walk-through (NVDA/VoiceOver) by a
  person. The automated checks cannot replace that.

**Performance**

- **No new JavaScript libraries.** The redesign is CSS plus about 100 lines
  of app code.
- **`styles.css`:** about 2,450 lines, roughly 545 more than before. It is
  cached by the service worker, whose cache name was bumped to `v136` so
  devices pick up the new files.
- **Fonts:** Inter and Manrope replace Plus Jakarta Sans, so the number of
  font downloads is about the same (`display=swap`, so text shows straight
  away). Optional improvement: host the two fonts on the site itself to
  avoid the Google Fonts request.
- **Animations:** only opacity is animated (it runs on the graphics chip),
  and only for a short moment.
- **Screenshots:** the images in `docs/` are compressed JPEGs of roughly
  25–115 KB each. They are not part of the app that users download.

## 12. Pages and areas not yet redesigned

All 33 app pages use the new design system. These parts were deliberately
left as they were, or only lightly touched:

1. **Printed and PDF output:** invoices, payslips, reports, PDF exports and
   staff ID badges. Their layout is tied to print sizes and to what has
   already been issued.
2. **Intro film and sector films:** the opening animations were left as they
   were. They can be switched off in Settings.
3. **Emails:** the backup and weekly-digest emails. These are sent by Cloud
   Functions, and changing them would mean a functions deploy.
4. **Chart shapes:** charts use the new colours, but their types and layout
   are unchanged. New chart designs would need their own review so that no
   figures change.
5. **Page-specific layouts:** pages were updated through shared components.
   None was rebuilt as a new bespoke layout, for example a new dashboard
   arrangement for the Livestock page. That can be the next phase, page by
   page, if wanted.

## 13. Staging verification

**Not done yet.** This environment must not touch the live Firebase project,
and it has no access to the staging project or to Netlify deploys. All
checks so far ran against the local copy with fake Firebase (§10).

Suggested steps:

1. Open a pull request from `claude/poultry-repo-review-4mngt6`. Netlify
   builds a Deploy Preview for it.
2. On the Deploy Preview (or the staging site), sign in with a staging test
   account and check:
   - the dashboard;
   - Sales & Customers;
   - Settings → Appearance (switch Light/Dark, then reload);
   - the Finance PIN screen;
   - a phone-size view.
3. Confirm MFA sign-in and step-up still work on staging.

## 14. Production deployment status

**Not deployed.** Nothing has gone to the live site. The changes are on the
branch `claude/poultry-repo-review-4mngt6` only. Production deployment waits
for the owner's approval, after staging is checked.

Because the service-worker cache name changed, installed copies of the app
will update themselves on their next visit after deployment.
