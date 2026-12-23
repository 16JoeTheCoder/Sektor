# Sektor v2.2.1: design (site + agent)

Palette: obsidian `#0B0B0D` canvas, carbon `#141418` panels, warm ink `#F3F1EC`, dim `#8E8A82`,
signal vermilion `#E83B1F`, ember `#FF6A3D` (glows only). One theme across every public page:
dark cells, outlined display words, ember numbers. No purple-blue gradients, no bone bands.

Type: Archivo variable (display 800, wide 125 / condensed 62), Space Grotesk body, JetBrains Mono
for labels, code and metrics (uppercase, 0.12em). No Inter or Roboto headlines.

Grid: 12 columns, max 1320px, 24px gutters (16px mobile). Store grid min 23rem cards.

Art (own 2D pipeline, Astro SVG with a seeded PRNG, no scripts): IsoCore isometric plate stack
with 18 docking cubes; PluginGlyph per plugin (family by category); DotGlobe halftone sphere.

Motion: CSS scroll timelines only, inside `@supports (animation-timeline: view())` and
`prefers-reduced-motion: no-preference`: page progress bar, hero explode/dock/spin, marquee,
heading wipe, pinned story (timeline-scope), sideways plugin rail (view-timeline), counters,
letter rise. Transform + opacity only, no transition-all, 0 KB public JS.

Section map: home = hero-core → marquee → scroll-story → manifesto grid → bento → plugin-rail →
stat-bar → comparison → faq → launch. New pages: how-it-works, plugins (+18 detail pages), docs,
pricing (forever free). Every first screen fits 1440x900 and 390x844.

Agent page (admin): centered 46rem chat column over a drifting code-glyph field with an accent glow
masked through it; composer pill with Plan / Auto / Bypass; dashed border in Plan, red in Bypass.
