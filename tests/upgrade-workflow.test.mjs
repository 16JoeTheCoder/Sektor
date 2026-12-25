// Runs the core-path block of .github/workflows/sektor-upgrade.yml against a Sektor-Core copy.
// Usage: node tests/upgrade-workflow.test.mjs <path-to-Sektor-Core-checkout> [tag=v2.4.0] [--typecheck]
// Builds a throwaway "upstream" repo from this working tree, tags it, then upgrades a copy of Sektor-Core.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const corePath = resolve(process.argv[2] ?? "");
const tag = process.argv[3]?.startsWith("v") ? process.argv[3] : "v2.4.0";
const typecheck = process.argv.includes("--typecheck");
if (!existsSync(join(corePath, "sektor.core-files.json"))) { console.error("Pass a Sektor-Core checkout."); process.exit(2); }
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const tmp = mkdtempSync(join(tmpdir(), "sektor-upgrade-"));
const upstream = join(tmp, "upstream");
const site = join(tmp, "site");
const filter = (src) => !/[\\/](node_modules|\.git|dist|\.astro|\.wrangler)([\\/]|$)/.test(src);

cpSync(root, upstream, { recursive: true, filter });
git(upstream, "init", "-q"); git(upstream, "add", "-A"); git(upstream, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "upstream"); git(upstream, "tag", tag);
cpSync(corePath, site, { recursive: true, filter });
git(site, "init", "-q"); git(site, "add", "-A"); git(site, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "site");
const before = JSON.parse(readFileSync(join(site, "sektor.core-files.json"), "utf8"));
// A site edit that must survive the upgrade.
const marker = "apps/sektor/sektor.seed.json";
const hadMarker = existsSync(join(site, marker));
if (hadMarker) { writeFileSync(join(site, marker), readFileSync(join(site, marker), "utf8").replace("{", '{"__siteEdit":true,')); git(site, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "site edit"); }
git(site, "fetch", "-q", upstream, `refs/tags/${tag}:refs/tags/${tag}`);

const yml = readFileSync(join(root, ".github/workflows/sektor-upgrade.yml"), "utf8");
const block = yml.slice(yml.indexOf("# SEKTOR-UPGRADE-CORE-BEGIN"), yml.indexOf("# SEKTOR-UPGRADE-CORE-END")).split("\n").map((line) => line.replace(/^ {10}/, "")).join("\n");
const out = execFileSync("bash", ["-c", block], { cwd: site, encoding: "utf8", env: { ...process.env, TARGET_TAG: tag, SEKTOR_SITE_PATHS_FILE: join(tmp, "site-paths.json") } });

const after = JSON.parse(readFileSync(join(site, "sektor.core-files.json"), "utf8"));
const checks = [];
const check = (name, ok, detail = "") => { checks.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`); };
check("downstream manifest was stale", before.corePaths.length < after.corePaths.length, `${before.version} ${before.corePaths.length} paths -> ${after.version} ${after.corePaths.length}`);
const updated = out.split("\n").filter((line) => line.startsWith("Updating core path:")).length;
check("every upstream core path pulled", updated === after.corePaths.filter((p) => !p.startsWith(".github/")).length, `${updated} pulled`);
const diffAgainstTag = git(site, "diff", "--cached", "--name-only", tag, "--", ...after.corePaths.map((p) => p.replace(/\/\*\*$/, "")).filter((p) => !p.startsWith(".github/"))).trim();
check("core paths identical to the tag", diffAgainstTag === "", diffAgainstTag.split("\n").slice(0, 3).join(", "));
check("boundary step passed", out.includes("Core-vs-site boundary verified"));
if (hadMarker) check("site edit survived", readFileSync(join(site, marker), "utf8").includes("__siteEdit"));
if (typecheck) {
  const run = (cmd) => { try { execFileSync("bash", ["-c", cmd], { cwd: site, stdio: "pipe" }); return true; } catch (error) { console.log(String(error.stdout ?? "").slice(-1500)); return false; } };
  check("upgraded site installs (frozen lockfile)", run("corepack pnpm install --frozen-lockfile"));
  check("upgraded site typechecks", run("corepack pnpm -r typecheck"));
}
console.log(`site copy left at ${site}`);
process.exit(checks.every(Boolean) ? 0 : 1);
