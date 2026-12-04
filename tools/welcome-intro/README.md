# Welcome introduction and sector films — how they were made

Played by `js/welcome-intro.js`; media in `videos/intro/`.

- **Welcome video** (14.2 s, 16:9): sunrise over tea fields → misty valley with sunbeams → horse and foal → cows grazing at dawn → hens in the evening sun → the farmhouse, joined with soft crossfades and slow camera moves.
- **Poultry film** (5.6 s): hens in a sunlit field → hens under the trees → the Kenokip Golden Eggs poultry house. Plays when Poultry is picked on the Dashboard.
- **Dairy Cattle film** (5.4 s): cows grazing at sunrise → cow and calf. Plays when Dairy Cattle is picked.
- **Horses film** (6.2 s): misty valley at sunrise → mare and foal → a foal by the paddock fence. Plays when Horses is picked.

Sector films play when you *enter* a sector (from the Dashboard, the menu or Switch sector), not again while moving between that sector's pages.
- **Music** (15.8 s): an original instrumental written for the farm — soft piano in D major over a warm pad, morning birds and a faint breeze — synthesised from scratch by `music.py` (no samples, no third-party music).

`render.py` builds all three masters from still photos (the landscape, hens and cows photos Enock supplied, plus `images/lightbox-horses.jpg`, `lightbox-calves.jpg`, `farmhouse.jpg` and `poultry-farm.jpg`). Each master is then encoded as:
- `<name>.mp4` / `.webm` — 1280×720 for laptops and tablets
- `<name>-480.mp4` / `.webm` — 854×480 for phones and data saver
- `<name>-poster.jpg` / `.webp` — the still shown while loading or if video can't play

To change a shot, edit the lists at the bottom of `render.py`, re-render, re-encode with the same names and bump `CACHE_NAME` in `sw.js`.
