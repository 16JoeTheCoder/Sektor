# Third-Party Notices

Sektor's core packages (`@sektor/core`, `@sektor/plugin`, `@sektor/cli`, `@sektor/starter`, and `@sektor/benchmark`) are dual-licensed under **MIT OR Apache-2.0** (see `LICENSE-MIT` and `LICENSE-APACHE`) and depend exclusively on permissive open-source packages.

## Showcase-Only Motion License Isolation (`apps/showcase`)

### GSAP (`gsap` 3.15.x)
- **Scope:** Strictly isolated inside `apps/showcase` (`sektor.josefyang.com`). `gsap` is **never** declared in or imported by `@sektor/core`, `@sektor/plugin`, `@sektor/cli`, or `@sektor/starter`.
- **License:** GreenSock / Webflow Standard No-Charge Commercial License (`https://gsap.com/licensing/`).
- **Note for Downstream Users:** If you fork `apps/showcase` for a commercial product that competes with GreenSock/Webflow animation tooling or requires redistribution under pure OSI-approved terms, remove `gsap` from `apps/showcase/package.json` and `apps/showcase/src/scripts/motion-clock.ts`. All core Sektor CMS packages remain 100% pure `MIT OR Apache-2.0`.

## Notable Open-Source Dependencies

- **Astro & `@astrojs/*`** — MIT License
- **EmDash (`emdash`, `@emdash-cms/cloudflare`)** — MIT License
- **React & React DOM** — MIT License
- **Tailwind CSS** — MIT License
- **Zod** — MIT License
- **Lenis (`lenis`)** — MIT License (`apps/showcase` only)
- **Motion (`motion`)** — MIT License (`apps/showcase` only)
- **Three.js (`three`)** — MIT License (`apps/showcase` only)
- **Playwright (`playwright-core`)** — Apache-2.0 License (`@sektor/cli` local visual oracle)
- **APCA-W3 (`0.0.98G-4g`)** — W3C Silver draft contrast constants implemented in `@sektor/core`
