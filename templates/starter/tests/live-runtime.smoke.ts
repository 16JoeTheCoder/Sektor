/**
 * Live-runtime HTTP smoke gate. Runs the REAL built starter (`astro build` output) in
 * workerd via `wrangler dev` on an ephemeral port, against a local D1 seeded from
 * `seed/seed.json` (EmDash's own `emdash seed`) plus Sektor fixtures (a running bandit
 * experiment and a preview branch), then asserts over real HTTP `fetch()`:
 *   - `/` 200 SSR HTML with seeded SEO tags, beacon, and sticky bandit attributes + cookie
 *   - `/llms.txt` 200 index; `Accept: text/markdown` on `/` returns clean Markdown with facts
 *   - `POST /_sektor/telemetry` 202 for a valid Sentinel payload, 400 for malformed
 *   - tampered `?branch=test&sig=bad` 403; a valid signed preview serves the overlay noindex
 * The server is always torn down in `finally`. Usage: pnpm build && pnpm test:live
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { buildBranchPreviewQuery, PASS2_BUDGETS } from "@sektor/core";
import { SEKTOR_BEACON_SOURCE, SektorRepository } from "@sektor/plugin";
import { openNodeSqlite } from "@sektor/plugin/sql/node";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bin = (name: string) => join(root, "node_modules", ".bin", name);
const PREVIEW_SECRET = "smoke-preview-secret-0123456789abcdef";
const results: Array<{ name: string; ok: boolean; detail?: string }> = [];

function check(name: string, ok: boolean, detail?: string): void {
	results.push({ name, ok, ...(detail && !ok ? { detail } : {}) });
}

async function freePort(): Promise<number> {
	return new Promise((resolvePort, reject) => {
		const server = createServer();
		server.unref();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => resolvePort(port));
		});
	});
}

async function seedSektorFixtures(dbPath: string): Promise<void> {
	const handle = openNodeSqlite(dbPath);
	try {
		const repo = new SektorRepository(handle.driver);
		await repo.init();
		await repo.insertExperiment({
			id: "exp_smoke_hero",
			pageSlug: "home",
			sectionId: "hero_home01",
			status: "running",
			variants: [
				{ id: "control", label: "Control", ops: [] },
				{ id: "direct", label: "Direct headline", ops: [{ op: "replace", path: "/headline", value: "Ship agent edits that never break the brand." }] },
			],
			weights: { control: 0.5, direct: 0.5 },
			winnerVariantId: null,
			minSamples: 100,
			winThreshold: 0.95,
			autoPromote: false,
		});
		await repo.createBranch({ slug: "spring-launch", baseRevMap: {}, description: "smoke preview", createdBy: "smoke" });
		await repo.upsertBranchEntry({
			branchSlug: "spring-launch",
			collection: "pages",
			entrySlug: "home",
			base: { title: "Sektor — the agent-native CMS for Cloudflare", seo: {}, sections: [] },
			sections: [
				{
					id: "hero_home01",
					type: "hero",
					version: 2,
					props: { headline: "Spring launch preview headline", primaryCta: { label: "See pricing", href: "/pricing" }, align: "left" },
					meta: { source: "agent", updatedAt: "2026-12-18T00:00:00.000Z" },
				},
			],
			seo: { description: "Preview of the spring launch homepage, rendered from a D1 copy-on-write branch overlay." },
			tokens: { title: "Spring launch — Sektor preview" },
		});
	} finally {
		handle.close();
	}
}

async function waitForReady(base: string, child: ChildProcess, timeoutMs = 120_000): Promise<void> {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (child.exitCode !== null) throw new Error(`wrangler exited early (code ${child.exitCode})`);
		try {
			const response = await fetch(`${base}/llms.txt`);
			if (response.status === 200) return;
		} catch {
			// not listening yet
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	throw new Error(`wrangler dev did not become ready within ${timeoutMs}ms`);
}

async function stop(child: ChildProcess | undefined): Promise<void> {
	if (!child || child.pid === undefined || child.exitCode !== null) return;
	const pid = child.pid;
	const exited = new Promise<void>((r) => child.once("exit", () => r()));
	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		child.kill("SIGTERM");
	}
	const timer = setTimeout(() => {
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			child.kill("SIGKILL");
		}
	}, 5000);
	await exited;
	clearTimeout(timer);
}

async function main(): Promise<number> {
	const config = join(root, "dist", "server", "wrangler.json");
	if (!existsSync(config)) {
		process.stderr.write("dist/server/wrangler.json missing: run `pnpm build` first\n");
		return 1;
	}
	const work = mkdtempSync(join(tmpdir(), "sektor-live-"));
	const state = join(work, "state");
	let child: ChildProcess | undefined;
	const log: string[] = [];
	try {
		const seedDb = join(work, "seed.db");
		const seeded = spawnSync(process.execPath, [join(root, "node_modules", "emdash", "dist", "cli", "index.mjs"), "seed", "seed/seed.json", "-d", seedDb], { cwd: root, encoding: "utf8" });
		if (seeded.status !== 0) throw new Error(`emdash seed failed: ${seeded.stderr || seeded.stdout}`);
		await seedSektorFixtures(seedDb);

		const created = spawnSync(bin("wrangler"), ["d1", "execute", "DB", "--local", "--persist-to", state, "--config", config, "--command", "SELECT 1"], { cwd: root, encoding: "utf8" });
		if (created.status !== 0) throw new Error(`wrangler d1 execute failed: ${created.stderr}`);
		const d1Dir = join(state, "v3", "d1", "miniflare-D1DatabaseObject");
		const d1File = readdirSync(d1Dir).find((file) => file.endsWith(".sqlite") && file !== "metadata.sqlite");
		if (!d1File) throw new Error("local D1 file was not created");
		for (const suffix of ["-wal", "-shm"]) rmSync(join(d1Dir, `${d1File}${suffix}`), { force: true });
		copyFileSync(seedDb, join(d1Dir, d1File));

		const port = await freePort();
		const base = `http://127.0.0.1:${port}`;
		child = spawn(bin("wrangler"), ["dev", "--local", "--persist-to", state, "--config", config, "--port", String(port), "--ip", "127.0.0.1", "--var", `SEKTOR_PREVIEW_SECRET:${PREVIEW_SECRET}`, "--show-interactive-dev-session=false"], {
			cwd: root,
			detached: true,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
		});
		child.stdout?.on("data", (chunk: Buffer) => log.push(chunk.toString()));
		child.stderr?.on("data", (chunk: Buffer) => log.push(chunk.toString()));
		await waitForReady(base, child);

		// --- `/`: SSR HTML + seeded SEO + beacon + bandit ---------------------------------
		const home = await fetch(`${base}/`, { headers: { accept: "text/html" } });
		const html = await home.text();
		check("GET / 200 text/html", home.status === 200 && (home.headers.get("content-type") ?? "").includes("text/html"), `status ${home.status}`);
		check("seeded SEO description meta", /<meta name="description" content="Sektor is an agent-native CMS for Cloudflare[^"]*"/.test(html));
		check(
			"canonical + og:image tags",
			/<link rel="canonical" href="http:\/\/127\.0\.0\.1:\d+\/?"/.test(html) && /<meta property="og:image" content="[^"]*og-sektor\.png"/.test(html),
			(html.match(/<(link rel="canonical"|meta property="og:[a-z]+")[^>]*>/g) ?? []).join(" "),
		);
		check("zero admin / Mission Control code in public HTML", !/sektor-mission|Mission Control|sektor-composer|SectionComposer|virtual:sektor\/admin/.test(html));
		check("Sentinel beacon inlined", html.includes("/_sektor/telemetry") && gzipSync(SEKTOR_BEACON_SOURCE).byteLength <= PASS2_BUDGETS.beaconGzipBytes);
		const variant = /data-sektor-exp="exp_smoke_hero" data-sektor-variant="(control|direct)"/.exec(html)?.[1];
		check("bandit attributes stamped before HTML streams", variant !== undefined);
		check("bandit variant props rendered", variant === "direct" ? html.includes("Ship agent edits that never break the brand.") : html.includes("Content your agents can edit without breaking the brand."));
		const cookie = home.headers.get("set-cookie") ?? "";
		const vid = /sektor_vid=([a-f0-9]{32})/.exec(cookie)?.[1];
		check("sektor_vid cookie HttpOnly SameSite=Lax", vid !== undefined && /HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie), cookie);
		let sticky = true;
		for (let i = 0; i < 3; i++) {
			const again = await (await fetch(`${base}/`, { headers: { accept: "text/html", cookie: `sektor_vid=${vid ?? ""}` } })).text();
			sticky &&= again.includes(`data-sektor-variant="${variant ?? "?"}"`);
		}
		check("bandit assignment is sticky per visitor", sticky);

		// --- agent surfaces ------------------------------------------------------------------
		const llms = await fetch(`${base}/llms.txt`);
		const llmsText = await llms.text();
		check("GET /llms.txt 200 index", llms.status === 200 && llmsText.startsWith("# Sektor") && llmsText.includes(`(${base}/pricing)`) && llmsText.includes("agent-native CMS for Cloudflare"), llmsText.slice(0, 200));
		const markdown = await fetch(`${base}/`, { headers: { accept: "text/markdown" } });
		const md = await markdown.text();
		check("Accept: text/markdown on / returns Markdown", markdown.status === 200 && (markdown.headers.get("content-type") ?? "").startsWith("text/markdown"));
		check("Markdown resolves canonical facts", md.includes("Sektor 0.1.0 runs on Workers Free") && !md.includes("{{facts.") && !/<\/?[a-z][^>]*>/i.test(md));

		// --- telemetry -----------------------------------------------------------------------
		const valid = await fetch(`${base}/_sektor/telemetry`, {
			method: "POST",
			headers: { "content-type": "text/plain;charset=UTF-8" },
			body: JSON.stringify({ r: "/", s: [{ k: "h", m: "Hydration failed: text content does not match", i: "calc_home03", y: "interactive-calculator" }], b: [{ x: "exp_smoke_hero", a: variant ?? "control", e: "i" }] }),
		});
		const validBody = (await valid.json()) as { ok?: boolean; accepted?: number; bandit?: number };
		check("POST /_sektor/telemetry valid -> 202", valid.status === 202 && validBody.ok === true && validBody.accepted === 1 && validBody.bandit === 1, JSON.stringify(validBody));
		const malformed = await fetch(`${base}/_sektor/telemetry`, { method: "POST", body: JSON.stringify({ r: "no-slash", s: [{ k: "nope" }] }) });
		check("POST /_sektor/telemetry malformed -> 400", malformed.status === 400, `status ${malformed.status}`);

		// --- previews ------------------------------------------------------------------------
		const tampered = await fetch(`${base}/?branch=test&sig=bad&exp=9999999999`);
		check("tampered preview -> 403", tampered.status === 403 && tampered.headers.get("x-robots-tag") === "noindex, nofollow", `status ${tampered.status}`);
		const query = await buildBranchPreviewQuery("spring-launch", new Date(Date.now() + 3_600_000).toISOString(), PREVIEW_SECRET);
		const preview = await fetch(`${base}/?${query}`);
		const previewHtml = await preview.text();
		check(
			"signed preview serves overlay noindex",
			preview.status === 200 && preview.headers.get("x-robots-tag") === "noindex, nofollow" && preview.headers.get("x-sektor-branch") === "spring-launch" && previewHtml.includes("Spring launch preview headline"),
			`status ${preview.status} robots ${preview.headers.get("x-robots-tag")}`,
		);
		const live = await (await fetch(`${base}/`, { headers: { cookie: `sektor_vid=${vid ?? ""}` } })).text();
		check("preview never mutates production", !live.includes("Spring launch preview headline"));

		const missing = await fetch(`${base}/definitely-not-a-page`);
		check("unknown route 404", missing.status === 404, `status ${missing.status}`);
	} catch (error) {
		check("smoke harness", false, error instanceof Error ? error.message : String(error));
	} finally {
		await stop(child);
		rmSync(work, { recursive: true, force: true });
	}
	const failed = results.filter((result) => !result.ok);
	process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, passed: results.length - failed.length, total: results.length, results }, null, 2)}\n`);
	if (failed.length > 0) process.stderr.write(`wrangler log tail:\n${log.join("").split("\n").slice(-30).join("\n")}\n`);
	return failed.length === 0 ? 0 : 1;
}

main().then((code) => {
	process.exitCode = code;
});
