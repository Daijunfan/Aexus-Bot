# Hunter × Hunter companions

Gon, Killua, Kurapika, Leorio, Hisoka and Chrollo use the shared Fate chibi animation layout. Their transparent strips contain eight 384 × 416 frames, paired as idle/blink, working, greeting, and resting. Static portraits are generated from the first frame.

`sources.json` contains the built-in image generation prompts and SHA-256 provenance. `scripts/build-companion-strips.mjs` fits and encodes each original 4 × 2 sheet with a common baseline. These are original TV anime fan illustrations. Public redistribution review remains pending.

The current chibi avatar is the separately authored head pair in `../portraits/head-motion/`. See `../portraits/companion-sources.json` for the head portrait artwork and prompts.
