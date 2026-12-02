# Welcome introduction — how it was made

The intro the app plays before sign-in (`js/welcome-intro.js`, media in `videos/intro/`).

- **Video** (13.6 s, 16:9): five shots joined with soft crossfades — horse and foal in warm morning light, cow and calf, the real layer-house chickens clip in slow motion, the poultry house, and the farmhouse. `render.sh` builds the master from the farm photos in `images/` (cropped to 2560×1440 as `s1.jpg`, `s2.jpg`, `s4.jpg`, `s5.jpg`) and the chickens clip in `video-assets/`. Web copies in `videos/intro/`:
  - `kenokip-welcome.mp4` / `.webm` — 1280×720 for laptops and tablets
  - `kenokip-welcome-480.mp4` / `.webm` — 854×480 for phones and data-saver
  - `kenokip-welcome-poster.jpg` / `.webp` — the still shown while loading, if video fails, and for reduced motion
- **Music** (15.8 s): an original instrumental written for the farm — soft piano in D major over a warm pad, morning birds and a faint breeze. `music.py` synthesises it from scratch (no samples, no third-party music), so the farm owns it outright. Encoded as `kenokip-welcome-music.m4a` (AAC) and `.webm` (Opus), about 200 KB each.

To swap in better footage later (your own phone clips of a sunrise, cattle, goats…), change a shot in `render.sh`, re-render, re-encode with the same file names and bump `CACHE_NAME` in `sw.js`.
