// Builds and signs a Sektor release for the direct upgrade path (v2.4.0+).
//
//   node scripts/make-release.mjs --keygen [--out ../sektor-release-key.pem]
//     Makes an Ed25519 key pair. Prints the key id and PUBLIC key to paste into RELEASE_PUBLIC_KEYS in
//     packages/core/src/release.ts, and writes the PRIVATE key to --out (never inside the repo). Store that file
//     as the SEKTOR_RELEASE_KEY secret of the protected "release" environment, then delete it locally.
//
//   SEKTOR_RELEASE_KEY="$(cat key.pem)" SEKTOR_RELEASE_KEY_ID=2026-12 node scripts/make-release.mjs [--out release]
//     After `corepack pnpm -r build`: bundles the Worker with `wrangler deploy --dry-run`, hashes every module and
//     static asset, writes them with flat names plus a signed sektor-release.json into --out. The release workflow
//     uploads that folder to the GitHub Release.
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const flag = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object"
  ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}` : JSON.stringify(v);
const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

if (process.argv.includes("--keygen")) {
  const out = resolve(flag("out", join(root, "..", "sektor-release-key.pem")));
  if (out.startsWith(root + "/")) { console.error("Write the private key outside the repository."); process.exit(1); }
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(out, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  const pub = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("base64");
  const id = new Date().toISOString().slice(0, 7);
  console.log(`Key id: ${id}\nPublic key: ${pub}\nPrivate key written to ${out} (store it as the SEKTOR_RELEASE_KEY secret, then delete this file).`);
  console.log(`Add to RELEASE_PUBLIC_KEYS in packages/core/src/release.ts:\n  "${id}": "${pub}",`);
  process.exit(0);
}

const pem = process.env.SEKTOR_RELEASE_KEY;
const keyId = process.env.SEKTOR_RELEASE_KEY_ID;
if (!pem || !keyId) { console.error("Set SEKTOR_RELEASE_KEY (PEM) and SEKTOR_RELEASE_KEY_ID."); process.exit(1); }
const app = join(root, "apps/sektor");
if (!existsSync(join(app, "dist/server/wrangler.json"))) { console.error("Build first: corepack pnpm -r build"); process.exit(1); }
const out = resolve(flag("out", join(root, "release")));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const bundle = mkdtempSync(join(tmpdir(), "sektor-bundle-"));
execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", bundle], { cwd: app, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const config = JSON.parse(readFileSync(join(app, "dist/server/wrangler.json"), "utf8"));
const flat = (rel) => rel.replace(/[^A-Za-z0-9._-]/g, "_");
const modules = walk(bundle).filter((p) => !p.endsWith("README.md") && !p.endsWith(".map")).map((path) => {
  const name = relative(bundle, path).split("\\").join("/");
  const buf = readFileSync(path);
  const file = `m_${flat(name)}`;
  copyFileSync(path, join(out, file));
  const type = name.endsWith(".wasm") ? "application/wasm" : /\.(m?js)$/.test(name) ? "application/javascript+module" : "text/plain";
  return { name, file, sha256: sha(buf), size: buf.length, type };
});
const clientDir = join(app, "dist/client");
let assetHeaders;
const assets = walk(clientDir).flatMap((path) => {
  const rel = relative(clientDir, path).split("\\").join("/");
  if (rel === "_headers") { assetHeaders = readFileSync(path, "utf8"); return []; }
  if (rel === "_redirects" || rel === ".assetsignore") return [];
  const buf = readFileSync(path);
  const digest = sha(buf);
  const file = `a_${digest.slice(0, 16)}${extname(rel).replace(/[^A-Za-z0-9.]/g, "")}`;
  copyFileSync(path, join(out, file));
  // Cloudflare keys assets by a 32-hex hash; wrangler hashes base64(content) + extension the same way.
  const cfHash = sha(Buffer.from(buf.toString("base64") + extname(rel).slice(1))).slice(0, 32);
  return [{ path: `/${rel}`, file, sha256: digest, cfHash, size: buf.length }];
});
const customDir = join(app, "src/sectors/custom");
const siteOwned = createHash("sha256");
for (const n of readdirSync(customDir).filter((n) => /\.(ts|tsx)$/.test(n)).sort()) siteOwned.update(n).update(readFileSync(join(customDir, n)));
const manifest = {
  format: 1, repo: process.env.GITHUB_REPOSITORY || "16JoeTheCoder/Sektor", version: pkg.version, minFrom: flag("min-from", "2.4.0"),
  schemaVersion: (readFileSync(join(app, "src/server/bootstrap.ts"), "utf8").match(/SCHEMA_VERSION = "(\d+)"/) ?? [])[1] ?? "0",
  mainModule: config.main ?? "entry.mjs", compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags ?? [],
  pristineSiteOwnedHash: siteOwned.digest("hex"), modules, assets, ...(assetHeaders ? { assetHeaders } : {}), createdAt: new Date().toISOString(), keyId,
};
if (assets.length > 900) { console.error(`${assets.length} assets: GitHub releases hold at most 1000 files.`); process.exit(1); }
const signature = sign(null, Buffer.from(canonical(manifest)), createPrivateKey(pem)).toString("base64");
writeFileSync(join(out, "sektor-release.json"), JSON.stringify({ manifest, signature }));
rmSync(bundle, { recursive: true, force: true });
console.log(`Signed v${manifest.version}: ${modules.length} modules, ${assets.length} assets in ${relative(root, out)}/`);
