#!/usr/bin/env node
/**
 * Sektor v2.5.0 deterministic build-time host asset merger & Wrangler config validator.
 * Runs at the end of `apps/sektor` build:
 * - Validates apps/sektor/wrangler.jsonc (fails if wrangler.toml exists, checks assets.directory, warns on >5 crons)
 * - No-op if apps/sektor/src/host/public does not exist
 * - Copies apps/sektor/src/host/public/** into apps/sektor/dist/client/ (failing on unwhitelisted overwrites)
 * - Safely concatenates host _headers with any Sektor _headers without dropping Service-Worker-Allowed or cache rules
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Strips JSONC line/block comments and trailing commas while preserving string literals verbatim. */
export function parseJsonc(raw) {
  let out = "";
  let inString = false;
  let escape = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  const cleaned = out.replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(cleaned);
}

function walkSorted(dir) {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir).sort();
  const out = [];
  for (const entry of entries) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walkSorted(full));
    else out.push(full);
  }
  return out;
}

export function validateWranglerConfig(repoRoot = REPO_ROOT) {
  const sektorDir = join(repoRoot, "apps/sektor");
  const forbiddenTomls = [join(sektorDir, "wrangler.toml"), join(repoRoot, "wrangler.toml")];
  for (const toml of forbiddenTomls) {
    if (existsSync(toml)) {
      throw new Error(`Forbidden wrangler.toml detected at ${relative(repoRoot, toml)}. Sektor uses wrangler.jsonc only.`);
    }
  }

  const jsoncPath = join(sektorDir, "wrangler.jsonc");
  if (!existsSync(jsoncPath)) {
    throw new Error("Missing apps/sektor/wrangler.jsonc.");
  }

  const config = parseJsonc(readFileSync(jsoncPath, "utf8"));
  const assetsDir = config?.assets?.directory;
  if (typeof assetsDir !== "string" || !assetsDir.trim()) {
    throw new Error('apps/sektor/wrangler.jsonc must configure "assets.directory" (e.g. "./dist/client").');
  }

  const warnings = [];
  const crons = config?.triggers?.crons;
  if (Array.isArray(crons) && crons.length > 5) {
    warnings.push(
      `wrangler.jsonc defines ${crons.length} cron triggers; Cloudflare Workers Free accounts allow at most 5 crons.`,
    );
  }
  return { config, warnings };
}

function readOverwriteWhitelist(hostPublicDir) {
  const allow = new Set();
  const file = join(hostPublicDir, ".sektor-overwrite");
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim().replace(/^\/+/, "");
      if (trimmed && !trimmed.startsWith("#")) allow.add(trimmed);
    }
  }
  const envList = process.env.SEKTOR_HOST_OVERWRITE ?? "";
  for (const item of envList.split(",")) {
    const trimmed = item.trim().replace(/^\/+/, "");
    if (trimmed) allow.add(trimmed);
  }
  return allow;
}

export function runHostMerge(opts = {}) {
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const hostPublicDir = opts.hostPublicDir ?? join(repoRoot, "apps/sektor/src/host/public");
  const distClientDir = opts.distClientDir ?? join(repoRoot, "apps/sektor/dist/client");

  const { warnings } = validateWranglerConfig(repoRoot);
  for (const warn of warnings) console.warn(`[host-merge] WARN: ${warn}`);

  if (!existsSync(hostPublicDir)) {
    return { mergedFiles: 0, headersMerged: false, warnings };
  }

  if (!existsSync(distClientDir)) {
    mkdirSync(distClientDir, { recursive: true });
  }

  const whitelist = readOverwriteWhitelist(hostPublicDir);
  const files = walkSorted(hostPublicDir);
  let mergedFiles = 0;
  let headersMerged = false;

  for (const src of files) {
    const rel = relative(hostPublicDir, src).split("\\").join("/");
    if (rel === ".sektor-overwrite") continue;

    if (rel === "_headers") {
      const destHeaders = join(distClientDir, "_headers");
      const existing = existsSync(destHeaders) ? readFileSync(destHeaders, "utf8").trim() : "";
      const incoming = readFileSync(src, "utf8").trim();
      const combined = [existing, incoming].filter(Boolean).join("\n\n");
      writeFileSync(destHeaders, combined ? `${combined}\n` : "", "utf8");
      headersMerged = true;
      continue;
    }

    const dest = join(distClientDir, rel);
    if (existsSync(dest) && !whitelist.has(rel)) {
      throw new Error(
        `[host-merge] Refusing to overwrite existing asset "${rel}" in dist/client. Add it to apps/sektor/src/host/public/.sektor-overwrite if intentional.`,
      );
    }
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    mergedFiles += 1;
  }

  return { mergedFiles, headersMerged, warnings };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const res = runHostMerge();
    if (res.mergedFiles > 0 || res.headersMerged) {
      console.log(`[host-merge] Merged ${res.mergedFiles} host public file(s)${res.headersMerged ? " + _headers" : ""}.`);
    } else {
      console.log("[host-merge] Verified wrangler.jsonc (no apps/sektor/src/host/public directory; no-op).");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
