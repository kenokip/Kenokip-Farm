# Motion and visual effects

The whole app has one moving-effects system. It follows the farm calendar
(`docs/CALENDAR-AND-CELEBRATIONS.md`), so effects switch on and off by date
without anyone touching them.

## What runs when

The single most important occasion of the day decides the effect, so
decorations never mix.

| Occasion | Moving effect | Decorations |
|---|---|---|
| Your birthday | confetti, balloons, gold sparkles | gold bunting, party hat on your profile picture, "Happy Birthday" banner with Replay on every page |
| Kenyan national days (Madaraka, Mashujaa, Jamhuri) | gentle black/red/green/white flecks | flag-colour bunting, banner |
| Easter / Eid / Labour Day / other holidays | soft petals, stars or sparkles | bunting, banner |
| Christmas season (to 30 Dec) | snow and sparkles | lights garland that twinkles, holly, swinging bauble, Santa hat |
| 31 Dec to 3 Jan | gold sparkles and glitter | gold lights garland, New Year banner on 31 Dec |
| Company occasions | sparkles | bunting, banner |
| Otherwise | the season: rain (raindrops), dry (warm golden motes), cool (soft light orbs) | none |

Each page header also has slow-drifting ornaments matched to its area:
coins and diamonds on finance pages, feathers on poultry, droplets and leaves
on dairy, horseshoes on horses, hearts and colourful dots on team pages.

## Built so it never gets in the way

- **One persistent layer.** The particles are drawn on one canvas on
  `<body>` (`js/fx.js`). The garland, ornaments and banner live in
  `#fx-top` and `#fx-ribbon`, outside the part of the page that is redrawn.
  Opening another page does not restart them. The tests check that the
  same canvas and banner carry on across pages.
- **Click-through.** The canvas ignores taps, sits under dialogs and fades
  out lower down the screen, so tables and figures stay easy to read.
- **Light on the device.** About 30 frames a second, fewer particles on
  small screens, and it stops completely when the app is in the background.
  It is removed entirely when effects are off.
- **Page animations only on a real page change.** Titles, cards and table
  rows slide in when you open a different page, never on background syncs.
- **Real figures only.** Headline figures count up the first time a page
  is opened in a session. They end on exactly the text the page rendered,
  and they don't count again on later visits.

## Turning it down or off

- **✨ button** in every page header: moving effects off or on for you.
- **Settings → Motion & effects** (this device): moving effects, strength
  (subtle / normal / lively), celebration effects, season effects, page
  animations, and a Preview button.
- **Settings → Calendar & celebrations** (owner): turning *animations* off
  stops moving effects for everyone; turning *decorations* off removes the
  garland, banner and hats.
- **Devices set to reduce motion** get no particles, page animations or
  twinkling. Decorations still show, standing still.

## Tests

`tests/e2e/fx.test.js` has 53 checks covering:

- the effect for each date;
- the birthday experience persisting across 5 pages;
- Replay;
- page animations only on page change;
- figures counting up once and ending on the real value;
- the ✨ button, personal settings and the farm switch;
- reduced motion;
- click-through and dialog order;
- pausing in the background;
- the phone layout;
- sign-in sparkles.
