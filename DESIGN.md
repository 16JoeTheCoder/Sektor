# Sektor v2.2 landing: design

Palette: obsidian `#0B0B0D` canvas, carbon `#141418` panels, bone `#E4DFD3` brutalist tiles,
warm ink `#F3F1EC`, dim `#8E8A82`, signal vermilion `#E83B1F`, ember `#FF6A3D` (beam core only).
No purple-blue gradients; the only gradient is the ember beam and the launch smoke.

Type: Archivo variable (self-hosted). Display = Archivo 800 at width 125 (wide monolith caps) and
width 62 (condensed brutalist words). Body = Space Grotesk 400/500. Labels/metrics = JetBrains Mono,
uppercase, 0.12em tracking. No Inter or Roboto headlines.

Grid: 12 columns, max 1320px, 24px gutters desktop / 16px mobile. Brutalist rows use a 6-track grid
with 2px carbon seams. Bento uses 4 tracks (sm=1, md=2, lg=2x2, xl=4).

Motion: CSS only. Scroll-driven via `animation-timeline: scroll()` (hero exit) and `view()` (entries),
inside `@supports (animation-timeline: view())`; without support everything renders static and visible.
`prefers-reduced-motion` turns every timeline off. Entries animate transform + opacity on small
children only, so no section ever rests hidden. No transition-all, no GSAP, 0 KB public JS.

Assets (own 2D pipeline, `scripts/gen-landing-assets.mjs`, seeded so builds are reproducible):
- `ridge.svg`: three noise ridgelines + cloud banks with ember rim light (hero floor).
- `blueprint.svg`: line-art Worker schematic (Hono, Astro, D1, KV, R2, MCP) with halftone fill and
  vermilion callouts (architecture).
- `smoke.svg`: layered ember smoke plumes behind the giant SEKTOR wordmark (launch footer).

Section map (home): hero-monolith (100svh, beam + ridge + floating stats) -> brutalist-grid
(BUILT / TO / DELIVER / DESIGNED / TO / PERFORM tiles + blueprint) -> bento-grid (Operator, 7 cards
with CSS visuals) -> sector-matrix (18 Sectors, tier marks) -> stat-bar (bone band) -> cta-banner
launch (crimson footer, giant clipped wordmark).

Mobile 390: hero headline clamps to 11vw, stats move under the beam, brutalist grid becomes 2
tracks, bento single column, every section's first screen fits 844px without clipping.
