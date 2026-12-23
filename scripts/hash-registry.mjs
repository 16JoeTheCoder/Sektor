// Recomputes the canonical SHA-256 of every manifest in registry/sectors.json (same algorithm as @sektor/core).
// Usage: node scripts/hash-registry.mjs [--check]
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const file = new URL("../registry/sectors.json", import.meta.url);
const sortKeys = (value, omitSha) => {
  if (Array.isArray(value)) return value.map((item) => sortKeys(item, false));
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (omitSha && key === "sha256") continue;
      if (value[key] !== undefined) out[key] = sortKeys(value[key], false);
    }
    return out;
  }
  return value;
};
const doc = JSON.parse(readFileSync(file, "utf8"));
let stale = 0;
for (const sector of doc.sectors) {
  const digest = createHash("sha256").update(JSON.stringify(sortKeys(sector, true))).digest("hex");
  if (sector.sha256 !== digest) stale++;
  sector.sha256 = digest;
}
if (process.argv.includes("--check")) {
  if (stale) { console.error(`${stale} manifest digest(s) are stale.`); process.exit(1); }
  console.log(`All ${doc.sectors.length} manifest digests verified.`);
} else {
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`Hashed ${doc.sectors.length} manifests (${stale} updated).`);
}
