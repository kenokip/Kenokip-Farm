# Kenokip Farm — Page-by-Page Visual Redesign (Phase 2)

*Empowering Innovation with Golden Ideas.*

Date: 21 December 2026 · App version v59 · Service-worker cache `kenokip-farm-v137`

## What this phase did

Phase 1 (`docs/UI-REDESIGN-REPORT.md`) set up the colours, type, light/dark themes and restyled shared components. Phase 2 makes each page look like a designed product page rather than a form. It adds:

- **Photographs on every working page:** a header photo, or an illustration where the farm has no photo yet.
- **Coloured headline cards:** the first row of figures on each page is shown as filled colour cards.
- **Dashboards:**
  - a larger welcome panel with the farm photo and a live clock;
  - sector cards in their own colours, each showing the real head-count;
  - a whole-farm total.
- **Settings and other many-section pages:** a menu down the left side instead of one long row of tabs.
- **Finance lock screen:** a "vault" layout with a protected-area panel beside the unchanged unlock form.
- **PIN screen:** the farm's hens behind a soft green veil, and a frosted keypad card.
- **Tables:** an initials avatar on every person or business name.

**What did not change:**
- business logic, Firestore data, Firebase Authentication, MFA, permissions, reports and calculations;
- every figure still comes from the farm's own records;
- no trend percentages were invented: where a card shows ▲/▼ it is the comparison the app already calculated from real data.

## 1. Route inventory

Collected by opening every page in the app (`sector` = a sector's own dashboard, shown here for Poultry):

| Page key | Title | Header image | Sub-views (Viewing menu) | Sections (tabs / side menu) |
|---|---|---|---|---|
| overview | Dashboard (whole farm) | own photo welcome panel | — | — |
| sector | Poultry / Dairy / Horses … dashboard | own photo welcome panel | — | — |
| flock | Flock | poultry house | Overview, Chicks, Growers, Hens, Cocks, Guinea Fowl, Brooding Hens | Overview, Batches, Losses & sales, Batch profitability, Flock asset value, Brooding, Flock losses all time |
| eggs | Eggs | eggs | Overview, Egg Log, Sold, Used & Lost | Overview, Egg crates, By month, Egg assets |
| feed | Feed | feed bag | — | Feed stock on hand, Feed log, Feed planner, Planned chicks |
| health | Animal Health | vet illustration | Overview, All records | Overview, Upcoming & due, Symptoms being watched |
| breeding | Breeding & Reproduction | chicks / calves / foals / goats (by sector) | — | Overview, Expected births & hatches, Mating records |
| production | Production | hens in the field / dairy cows | — | Overview, Egg production 30 days, Milk 30 days, Milk this month — where it went |
| inventory | Inventory | feed mash | — | — |
| sensors | Sensors (poultry house) | hens | — | Connect your sensor box, What the readings mean, Alert limits & lights |
| livestock | Dairy Cattle / Horses / Goats & Sheep / Pigs / Rabbits … | cows / horses / goats illustration / pasture | per species | per species |
| crops | Crops | tea-hills landscape | — | — |
| customers | Sales & Customers | egg trays | — | — |
| suppliers | Suppliers & Purchases | feed bag | — | — |
| expenses | Expenses | finance illustration | — | Overview, Egg assets vs. spend, All expenses |
| income | Income | finance illustration | — | — |
| finance | Finance & M-Pesa | finance illustration | Statement | (locked until unlocked) |
| payroll | Salaries & Payroll | finance illustration | — | Overview, Payslips, Employees, Reports, Settings |
| mypay | Salary & Benefits (employee) | finance illustration | — | — |
| reports | Reports & Analytics | cattle on pasture | — | Overview, Activity Statement, Management summaries, Monthly report, Profit by enterprise, Flock & eggs, Excel exports, Email summary |
| team | Team | team illustration | — | App updates, Team, Finance portal password, Finance security, Permissions, Email delivery, Activity log, Access log, Till payment webhook activity |
| directory | Team Directory | team illustration | — | Your profile, Departments & reporting |
| attendance | Attendance | team illustration | — | — |
| leave | Leave | team illustration | — | Overview, Requests to decide, Approved and upcoming, Leave balances, My leave |
| duties | Duties | team illustration | — | — |
| performance | Performance | team illustration | — | — |
| careers | Careers | poultry house | — | Overview, Open positions, Applications, Manage jobs |
| messages | Messages | none (utility page) | — | — |
| signoffs | Pending signatures | none (utility page) | — | — |
| settings | Settings | settings illustration | — | Your account, Farm profile, Farm rules, Working hours, Vaccination schedule, Team security, Protect money records, Backup & data, Farm Setup, Sector, Trash, Language, Appearance, Currencies, Welcome introduction, About this app |
| trash | Trash | none (utility page) | — | — |
| about | About | farmhouse | — | Overview, The Kenokip Farm story, About Enock, Farm gallery |
| contact | Contact us | landscape | — | Contact us, Messages, Edit details |
| sign-in / forgot / reset | Sign-in screens | brand panel with farm photo | — | — |
| PIN / Finance lock | Finance access | hens photo / vault panel | — | — |

## 2. Page-by-page design plan and status

| Area | Design | Status |
|---|---|---|
| Whole-farm dashboard | Large farm-photo welcome panel, live date and time card, quick actions; sector cards in sector colours with live head-counts and a whole-farm total; alerts; existing KPI and chart sections | Done |
| Sector dashboards | Sector photo welcome panel; first KPI row as filled colour cards (emerald, blue, amber, purple; coral for warnings) | Done |
| Poultry pages (flock, eggs, feed, breeding, production, sensors) | Poultry photos in the header; headline cards; long tab rows become a side menu | Done |
| Dairy, horses, goats/sheep, pigs, rabbits | Species photo in the header (goats/sheep: illustration); sector colours (dairy blue, goats/sheep purple, horses brown) | Done |
| Animal Health | Vet illustration header; coral warning cards | Done |
| Sales & Customers, Suppliers | Product and feed photos; filled headline cards; initials avatars in the directories | Done |
| Finance, Expenses, Income, Payroll, My pay | Finance illustration header; vault-style lock screen | Done |
| Team, Directory, Attendance, Leave, Duties, Performance, Careers | Team illustration header; side menus where there are many sections | Done |
| Reports | Pasture photo; side menu for the eight report types | Done |
| Settings | Settings illustration; 16 sections in an icon side menu | Done |
| Sign-in, PIN, Finance lock | Brand panel (phase 1); photo PIN screen; vault lock panel | Done |
| Messages, Pending signatures, Trash | Kept as plain utility pages with the shared styling | Intentionally plain |

## 3. Design system additions (in `styles.css`)

- **`.topbar.has-hero`:** the page header photo. The image fades in from the right, and the title and actions keep a calm surface. On phones it becomes a soft strip with a frosted title card.
- **`.stats-hero`:** filled headline cards for both number-tile rows and dashboard KPI rows. White text meets WCAG AA (at least 4.5:1) on every colour used.
- **`.dash-hero`, `.dash-clock`, `.dash-sector`:** the dashboard welcome panel, clock card and sector cards.
- **`.panel.ct-side`:** the side-menu layout for pages with 6 or more sections (screens 1100px and wider). Smaller screens keep the scrolling tab row.
- **`.fin-gate`:** the Finance lock screen layout.
- **`table.has-avatars`:** initials avatars drawn by CSS from a data attribute, so the cell's own text is unchanged.

## 4. Photography and asset inventory

All header images live in `images/hero/`. Each is between 20 and 92 KB, and the illustrations are 1–4 KB. Images are cached by the service worker once seen.

| File | Source | Used on |
|---|---|---|
| poultry.webp, hens.webp, eggs.webp, egg-trays.webp, feed.webp, mash.webp, chicks.webp, cocks.webp, growers.webp | Kenokip Farm's own photos (`images/`) | Flock, Sensors, Eggs, Customers, Feed, Suppliers, Inventory, Breeding, Careers |
| cattle.webp, calves.webp, horses.webp, foals.webp, farm.webp, founder.webp | Kenokip Farm's own photos | Dairy, horse breeding, About |
| landscape.webp, pasture.webp, hens-field.webp | Posters from the app's intro films (`videos/intro/`). These look generated or illustrative rather than documentary farm photos | Crops, Contact, Reports, Production, PIN screen |
| finance.svg, health.svg, goats.svg, team.svg, settings.svg | Drawn for the app. Each file says in a comment that it is an illustration, not a photograph | Money pages, Animal Health, Goats & Sheep, Team pages, Settings |

**Photos not yet available:** goats and sheep, money and cash handling, veterinary work, staff, milk products, a feed store or warehouse. Unsplash was allowed in this environment, but its search blocks automated access, so no stock photos were fetched. To replace an illustration with a real photo, add a wide image (about 1100×440) to `images/hero/` and change its file name in `PAGE_HERO` in `app.js`. For staff, real profile photos uploaded in Team Directory are better than stock people.

## 5. Responsive testing

Every page was opened at 1440×900 (light and dark) and 390×844 (phone): 90 screenshots, with no script errors. The existing `devices` test opens every page at phone, tablet and laptop sizes and checks for sideways overflow; it passed.

## 6. Regression results

`cd tests && npm test` passed all checks (exit 0), in two runs this phase:

- **Unit suites (12):** merge, webhooks, change log, staging, 2-step, account security, App Check, push guard, backup scope, employee directory, badges, regions.
- **End-to-end suites (20):** saving, saving-reopen, features, animals, money-move, business, employees, directory, shifts, sectors, reports, pdf, devices, payments, staff-settings, recovery, mfa, stepup, badges, theme.

The rules emulator tests (`npm run test:all`) need Java and were not run. No rules files changed.

## 7. Screenshots

`docs/screenshots/v2/`:

- `<page>-desktop.jpg` for all 30 pages;
- `-dark.jpg` and `-phone.jpg` for overview, sector, customers, finance, settings and health;
- `pin-desktop.jpg` and `signin-desktop.jpg`.

All screenshots use the test data, not live farm data.

## 8. Requested pages that do not exist in the app yet

The brief lists some pages the app has no feature for. Making them would mean new records and new database fields, not a visual change, so they were **not** built or faked:

- **Poultry:** separate incubation page (hatching and brooding live under Flock → Brooding and Breeding), vaccination as its own page (it is part of Animal Health and Settings → Vaccination schedule).
- **Dairy:** separate milking-session records, pregnancy and calving pages (these are inside the Dairy Cattle page).
- **Horses:** stable, paddock, training and activities.
- **Health:** vet appointments, quarantine, a separate medication inventory (medicines are in Inventory).
- **Finance:** budgets, cash-flow statement, separate accounts receivable and payable pages (amounts owed are shown in Sales & Customers and Suppliers), purchase orders.
- **Settings:** a full audit-log viewer and an integrations page beyond what Team → logs and webhook activity already show.

These can be built one by one as new features if wanted.

## 9. Remaining visual work

- Individual record views (animal profile, transaction detail) use the shared restyled modal and card components but were not redesigned one by one.
- Real photos for goats and sheep, finance, veterinary work, staff and milk products (see §4).
- Charts keep their existing types; only their colours follow the palette.

## 10. Staging and production

- **Staging:** not deployed from here. A pull request from `claude/poultry-repo-review-4mngt6` produces a Netlify Deploy Preview that uses the test Firebase project.
- **Production:** not deployed. It needs the owner's approval, given by merging the pull request.
