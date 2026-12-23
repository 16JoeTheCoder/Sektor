#!/usr/bin/env node
// Sektor landing art: a tiny, dependency-free, seeded 2D pipeline that writes SVG assets.
// Run: node scripts/gen-landing-assets.mjs   (outputs apps/sektor/src/components/landing/art/*.svg)
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const out = join(dirname(fileURLToPath(import.meta.url)), "../apps/sektor/src/components/landing/art");
mkdirSync(out, { recursive: true });

/** Mulberry32: small seeded PRNG so every build draws the same art. */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** 1D value noise with cosine interpolation, summed over octaves. */
function noise1d(seed, octaves = 5) {
  const r = rng(seed);
  const lattice = Array.from({ length: 512 }, () => r());
  const at = (x) => { const i = Math.floor(x); const f = x - i; const t = (1 - Math.cos(f * Math.PI)) / 2; return lattice[i & 511] * (1 - t) + lattice[(i + 1) & 511] * t; };
  return (x) => { let sum = 0, amp = 1, freq = 1, norm = 0; for (let o = 0; o < octaves; o++) { sum += at(x * freq) * amp; norm += amp; amp *= 0.5; freq *= 2.1; } return sum / norm; };
}
const f1 = (n) => Math.round(n * 10) / 10;

/* ---------- ridge.svg: ridgelines + cloud banks lit by the beam ---------- */
function ridge() {
  const W = 1600, H = 720;
  const layers = [
    { seed: 11, base: 0.36, amp: 0.22, scale: 0.0042, fill: "#1A1717", rim: 0.55 },
    { seed: 23, base: 0.52, amp: 0.20, scale: 0.0058, fill: "#121012", rim: 0.35 },
    { seed: 37, base: 0.70, amp: 0.16, scale: 0.0080, fill: "#0B0B0D", rim: 0.2 },
  ];
  const paths = layers.map((l, li) => {
    const n = noise1d(l.seed);
    const pts = [];
    for (let x = 0; x <= W; x += 8) {
      // Ridges part around the centre so the beam has a valley to rise from.
      const valley = Math.exp(-(((x - W / 2) / (W * 0.16)) ** 2)) * 0.22;
      const y = H * (l.base + valley) - n(x * l.scale) * H * l.amp;
      pts.push(`${x},${f1(y)}`);
    }
    return `<path d="M0,${H} L${pts.join(" L")} L${W},${H} Z" fill="${l.fill}"/>
<path d="M${pts.join(" L")}" fill="none" stroke="url(#rim)" stroke-width="${2 - li * 0.5}" opacity="${l.rim}"/>`;
  });
  const r = rng(91);
  const puffs = [];
  for (let i = 0; i < 70; i++) {
    const side = i % 2 ? 1 : -1;
    const x = W / 2 + side * (W * (0.12 + r() * 0.42));
    const y = H * (0.28 + r() * 0.34);
    const rad = 40 + r() * 120;
    const glow = Math.max(0, 1 - Math.abs(x - W / 2) / (W * 0.5));
    puffs.push(`<circle cx="${f1(x)}" cy="${f1(y)}" r="${f1(rad)}" fill="${glow > 0.55 ? "#5A2A22" : "#2A2526"}" opacity="${f1(0.18 + glow * 0.4)}"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMax slice" role="img" aria-label="">
<defs>
<filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="22"/></filter>
<linearGradient id="rim" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#E83B1F" stop-opacity="0"/><stop offset="0.5" stop-color="#FF6A3D"/><stop offset="1" stop-color="#E83B1F" stop-opacity="0"/></linearGradient>
<radialGradient id="glow" cx="0.5" cy="0.62" r="0.5"><stop offset="0" stop-color="#E83B1F" stop-opacity="0.38"/><stop offset="1" stop-color="#E83B1F" stop-opacity="0"/></radialGradient>
</defs>
<rect width="${W}" height="${H}" fill="url(#glow)"/>
<g filter="url(#soft)">${puffs.join("")}</g>
${paths.join("\n")}
</svg>`;
}

/* ---------- blueprint.svg: line-art schematic with halftone and callouts ---------- */
function blueprint() {
  const W = 1200, H = 560;
  const r = rng(5);
  const box = (x, y, w, h, label, sub, hatch = false) => `<g>
<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${hatch ? "url(#dots)" : "none"}" stroke="#E4DFD3" stroke-width="1.5"/>
<rect x="${x + 6}" y="${y + 6}" width="${w - 12}" height="${h - 12}" fill="none" stroke="#E4DFD3" stroke-opacity="0.35"/>
<text x="${x + 14}" y="${y + 30}" font-family="JetBrains Mono, monospace" font-size="15" fill="#E4DFD3" letter-spacing="1.5">${label}</text>
<text x="${x + 14}" y="${y + 50}" font-family="JetBrains Mono, monospace" font-size="11" fill="#8E8A82" letter-spacing="1">${sub}</text></g>`;
  const call = (x1, y1, x2, y2) => `<path class="call" d="M${x1},${y1} L${x2},${y1} L${x2},${y2}" fill="none" stroke="#E83B1F" stroke-width="1.5"/><rect x="${x2 - 5}" y="${y2 - 5}" width="10" height="10" fill="none" stroke="#E83B1F" stroke-width="1.5"/>`;
  const grain = Array.from({ length: 260 }, () => `<circle cx="${f1(r() * W)}" cy="${f1(r() * H)}" r="${f1(0.6 + r() * 1.2)}" fill="#E4DFD3" opacity="${f1(0.05 + r() * 0.12)}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="">
<defs><pattern id="dots" width="7" height="7" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.1" fill="#E4DFD3" opacity="0.5"/></pattern>
<pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#E4DFD3" stroke-opacity="0.07"/></pattern></defs>
<rect width="${W}" height="${H}" fill="url(#grid)"/>
${grain}
${box(80, 60, 300, 110, "EDGE REQUEST", "one Cloudflare Worker")}
${box(470, 40, 250, 150, "HONO /api", "REST + 5-tool MCP", true)}
${box(810, 60, 300, 110, "ASTRO SSR", "0 KB framework JS")}
${box(160, 300, 230, 120, "D1", "pages · sectors · stock")}
${box(485, 300, 230, 120, "KV", "L0 brief · redirects", true)}
${box(810, 300, 230, 120, "R2", "media · backups")}
${box(470, 450, 250, 80, "REPO API", "GitHub, Tier C")}
<g stroke="#E4DFD3" stroke-width="1.2" fill="none" opacity="0.8">
<path d="M380 115 H470"/><path d="M720 115 H810"/><path d="M595 190 V300"/><path d="M520 190 L275 300"/><path d="M670 190 L925 300"/><path d="M595 420 V450"/>
</g>
${call(1110, 115, 1160, 250)}${call(80, 360, 40, 200)}${call(720, 490, 1000, 470)}
</svg>`;
}

/* ---------- smoke.svg: ember plumes for the launch footer ---------- */
function smoke() {
  const W = 1600, H = 600;
  const r = rng(77);
  const plumes = [];
  for (let p = 0; p < 9; p++) {
    const n = noise1d(200 + p, 4);
    const x0 = (p / 8) * W;
    let d = `M${f1(x0)},${H}`;
    for (let y = H; y >= 0; y -= 20) d += ` L${f1(x0 + (n(y * 0.006) - 0.5) * 420)},${y}`;
    plumes.push(`<path d="${d}" fill="none" stroke="${p % 3 === 0 ? "#FF6A3D" : "#B7200F"}" stroke-width="${f1(40 + r() * 90)}" stroke-linecap="round" opacity="${f1(0.18 + r() * 0.3)}"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" role="img" aria-label="">
<defs><filter id="blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="28"/></filter>
<linearGradient id="bg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#E83B1F"/><stop offset="0.55" stop-color="#7A1408"/><stop offset="1" stop-color="#140707"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>
<g filter="url(#blur)">${plumes.join("")}</g>
</svg>`;
}

for (const [name, svg] of Object.entries({ "ridge.svg": ridge(), "blueprint.svg": blueprint(), "smoke.svg": smoke() })) {
  writeFileSync(join(out, name), `${svg}\n`);
  console.log(`${name}: ${(svg.length / 1024).toFixed(1)} KB`);
}
