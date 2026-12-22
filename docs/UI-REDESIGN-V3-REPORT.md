# Kenokip Farm — Navigation, icons, titles and typography (V3)

Design reference: the owner's sample dashboard. It has:
- a bright green sidebar with photo thumbnails for the animal sectors;
- a gold pill for the active page;
- gold group headings with a rule line;
- colourful module icons.

**Scope: visual only.** Routes, data, Firebase, permissions, authentication and business logic are unchanged. Every link in the menu still opens the same page as before. All numbers still come from the farm's records.

## Checklist

| Area | Before | After |
|---|---|---|
| Sidebar background | Dark forest gradient; near-black in dark mode | Richer forest green with a soft gold glow and a faint leaf pattern. It stays deep green in dark mode. |
| Group headings | Farm / Business / Team (grey) | Livestock Operations, Farm Management, Business & Finance, People & Workforce, Administration. Gold small caps with a fading gold rule. |
| Icons | One flat style, mostly grey | A colour pair for each module, shown as a gradient chip. Poultry, Dairy Cattle and Horses use small square photos from the farm's own collection. |
| Active page | Faint tint and a gold side bar | A gold pill with deep-green text. The icon chip turns forest green with gold. |
| Hover | Background tint | Tint, a small slide, and the icon lifts slightly |
| Sub-menus | Plain icons | Smaller colour chips on a gold guide line |
| Footer | Role pill and email | Initials avatar with an online dot, name and role, then email |
| Page titles | One plain heading style | Category label in the module colour, a larger deep-green title, a clearer subtitle and a gradient icon badge |
| Section headings | Plain text | Coloured icon chip matched to the topic: eggs amber, health coral, money emerald, people indigo, security forest |
| Settings side menu | Grey icons | Coloured chips in the same system |
| Form windows | Plain heading | Coloured heading chip and an accent strip in the topic colour |
| Key values in tables | Plain | Amounts still owed in amber, money received in emerald. Colour only; the numbers are unchanged. |
| Buttons | Flat green | The main page action is gold. Other primary buttons are a green gradient. All buttons lift on hover and press in when tapped. |

### Module colour pairs

Defined in `styles.css` as `.tone-*` with `--t1`, `--t2`, `--tc` and `--tcd`:

| Tone | Used for |
|---|---|
| gold | Dashboard, sales, payroll |
| amber | Poultry |
| blue | Dairy cattle, directory |
| brown | Horses |
| coral | Health, expenses |
| violet | Breeding, leave |
| emerald | Production, finance, income |
| leaf | Feed, crops |
| teal | Suppliers, inventory |
| indigo | Reports, team |
| pink | Pigs |
| silver | Settings |
| forest | Security |

## Wording changes

Only the menu labels and page headings changed. No page key or action changed.

| Before | After (menu) | After (page title) |
|---|---|---|
| Dashboard | Whole farm / Dashboard | Farm Dashboard |
| Poultry sector dashboard | Poultry dashboard | Poultry Operations |
| Dairy Cattle dashboard | Dairy Cattle dashboard | Dairy Cattle Operations |
| Production | Production Management | Production Management |
| Suppliers & Purchases | Suppliers & Procurement | Suppliers & Procurement |
| Expenses & Income (group) | Finance & Accounting | — |
| Sales & Customers | Sales & Customers | Sales & Customer Management |
| Finance | Finance & M-Pesa | Finance & M-Pesa |
| Team (group) | Team & Workforce | People & Workforce (Manage team page) |
| Careers | Careers & Recruitment | Careers & Recruitment |
| Settings | Farm Settings | Farm Administration |
| Flock / Eggs / Feed | unchanged | Flock Management / Egg Production / Feed Management |
| Inventory / Crops / Sensors | unchanged | Inventory & Supplies / Crop Production / Poultry House Monitor |
| Income / Expenses | unchanged | Farm Income / Farm Expenses |
| Trash | — | Recycle Bin |

Subtitles describe only what each page already does. Pages whose subtitle depends on the person's role keep their own. Swahili mode keeps its existing translations, and the new group headings have Swahili equivalents.

Security settings stay inside Settings and are visible only to the roles that could see them before.

## Screenshots

`docs/screenshots/v3/` has a `-before` and an `-after` file for each view, in light and dark. Numbers 01–12 match the request:

| No. | View |
|---|---|
| 01 | Full sidebar (whole farm) |
| 01b | Sidebar inside the Poultry sector |
| 02 | Farm dashboard |
| 03 | Poultry dashboard |
| 04 | Dairy dashboard |
| 05 | Sales & Customers |
| 06 | Finance & M-Pesa |
| 07 | Team directory |
| 08 | Settings |
| 09 | Animal registration |
| 10 | Financial transaction (Add income) |
| 11 | PIN screen |
| 11a | Sign-in |
| 12 | Mobile navigation drawer |

The sign-in and PIN screens were redesigned in the previous round and look the same here.

## Testing

- `cd tests && npm test`: all checks passed (unit and end-to-end).
- The sidebar test now looks for the new heading words ("Livestock Operations", "Farm Management" instead of "Sectors", "Farm-wide"). What it checks is unchanged.
- All 32 pages were captured at 1440px light, 1440px dark and 390px phone, with no script errors.
- The rules emulator tests were not run because they need Java. No rules files changed.

## Not done / next

- Goats & sheep, pigs and rabbits use colour icon chips rather than photos, because the farm has no photos of them yet. Add square photos to `NAV_THUMB` in `app.js` to switch them over.
- The sample's chart cards, "Recent activities" feed and "Upcoming tasks" list are new features, not styling, so they were not added.
- Cash balance and month-on-month percentages in the sample were not copied, because they would need figures the app does not record in that form.
