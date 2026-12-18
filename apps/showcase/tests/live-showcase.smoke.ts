/**
 * Automated Live-Runtime HTTP Smoke Gate for `apps/showcase` (`sektor.josefyang.com`).
 * Pre-seeds a local SQLite D1 DB from `seed/seed.json`, boots the real built `apps/showcase`
 * Worker under `wrangler dev` on an ephemeral port (guaranteed teardown in `finally`), and asserts:
 *  - All 5 routes (`/`, `/dashboard`, `/about`, `/benchmarks`, `/docs`) return 200 with valid
 *    `<title>`, `<meta name="description">`, `<link rel="canonical">`, and `og:image`
 *  - Rendered `/` and `/benchmarks` HTML dynamically matches verified figures from
 *    `apps/benchmark/results/latest.json`
 *  - `/llms.txt` and `/llms-full.txt` return 200; `GET /` with `Accept: text/markdown` returns
 *    clean Markdown containing resolved canonical facts and zero HTML tags
 *  - `POST /_sektor/telemetry` accepts valid beacon payload (202) and rejects malformed (400)
 *  - `POST /api/waitlist`: valid -> 201 created; duplicate -> 200 already_registered;
 *    invalid email -> 400; filled honeypot -> 400
 *  - Zero admin marker leaks in public HTML/scripts
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { PASS2_BUDGETS } from "@sektor/core";
import { SEKTOR_BEACON_SOURCE, SektorRepository } from "@sektor/plugin";
import { openNodeSqlite } from "@sektor/plugin/sql/node";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bin = (name: string) => join(root, "node_modules", ".bin", name);
const benchmarkPath = resolve(root, "../benchmark/results/latest.json");
const benchmark = JSON.parse(readFileSync(benchmarkPath, "utf8")) as {
	coldStartReductionPct: number;
	totalSessionReductionPct: number;
	baseline: { totalSessionTokens: number; coldStartInputTokens: number };
	sektor: { totalSessionTokens: number; coldStartInputTokens: number };
};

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

async function waitForReady(base: string, child: ChildProcess, timeoutMs = 120_000): Promise<void> {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (child.exitCode !== null) throw new Error(`wrangler exited early (code ${child.exitCode})`);
		try {
			const response = await fetch(`${base}/llms.txt`);
			if (response.status === 200) return;
		} catch {
			// not ready yet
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
		process.stderr.write("dist/server/wrangler.json missing: run `corepack pnpm --filter @sektor/showcase build` first\n");
		return 1;
	}

	const work = mkdtempSync(join(tmpdir(), "sektor-showcase-live-"));
	const state = join(work, "state");
	let child: ChildProcess | undefined;
	const log: string[] = [];

	try {
		const seedDb = join(work, "seed.db");
		const seeded = spawnSync(
			process.execPath,
			[join(root, "node_modules", "emdash", "dist", "cli", "index.mjs"), "seed", "seed/seed.json", "-d", seedDb],
			{ cwd: root, encoding: "utf8" },
		);
		if (seeded.status !== 0) throw new Error(`emdash seed failed: ${seeded.stderr || seeded.stdout}`);

		const handle = openNodeSqlite(seedDb);
		try {
			const repo = new SektorRepository(handle.driver);
			await repo.init();
		} finally {
			handle.close();
		}

		const created = spawnSync(bin("wrangler"), ["d1", "execute", "DB", "--local", "--persist-to", state, "--config", config, "--command", "SELECT 1"], { cwd: root, encoding: "utf8" });
		if (created.status !== 0) throw new Error(`wrangler d1 execute failed: ${created.stderr}`);
		const d1Dir = join(state, "v3", "d1", "miniflare-D1DatabaseObject");
		const d1File = readdirSync(d1Dir).find((file) => file.endsWith(".sqlite") && file !== "metadata.sqlite");
		if (!d1File) throw new Error("local D1 file was not created");
		for (const suffix of ["-wal", "-shm"]) rmSync(join(d1Dir, `${d1File}${suffix}`), { force: true });
		copyFileSync(seedDb, join(d1Dir, d1File));

		const port = await freePort();
		const base = `http://127.0.0.1:${port}`;
		child = spawn(
			bin("wrangler"),
			["dev", "--local", "--persist-to", state, "--config", config, "--port", String(port), "--ip", "127.0.0.1", "--show-interactive-dev-session=false"],
			{
				cwd: root,
				detached: true,
				stdio: ["ignore", "pipe", "pipe"],
				env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
			},
		);
		child.stdout?.on("data", (chunk: Buffer) => log.push(chunk.toString()));
		child.stderr?.on("data", (chunk: Buffer) => log.push(chunk.toString()));
		await waitForReady(base, child);

		// 1. All 5 public routes return 200 with full SEO metadata + zero admin leaks
		const routes = ["/", "/dashboard", "/about", "/benchmarks", "/docs"];
		const htmlByRoute = new Map<string, string>();
		const adminLeakRe = /MissionControlPage|ReviewInboxTab|VisualDiffViewer|ThemeStudioTab|ConnectAgentTab|SectionComposer|virtual:sektor\/admin|sektor-composer|sektor-mission/;

		for (const route of routes) {
			const res = await fetch(`${base}${route}`, { headers: { accept: "text/html" } });
			const html = await res.text();
			htmlByRoute.set(route, html);
			const hasTitle = /<title>[^<]+<\/title>/.test(html);
			const hasDesc = /<meta name="description" content="[^"]{20,}"/.test(html);
			const hasCanonical = /<link[^>]+rel="canonical"[^>]+href="https?:\/\/[^"]+"/i.test(html) || /<link[^>]+href="https?:\/\/[^"]+"[^>]+rel="canonical"/i.test(html);
			const hasOg = /<meta property="og:image" content="[^"]*og-sektor\.png"/.test(html);
			const noLeak = !adminLeakRe.test(html);
			check(`GET ${route} 200 + SEO tags`, res.status === 200 && hasTitle && hasDesc && hasCanonical && hasOg, `status=${res.status} title=${hasTitle} desc=${hasDesc} canon=${hasCanonical} og=${hasOg} links=${(html.match(/<link[^>]*>/gi) ?? []).join(" ")}`);
			check(`GET ${route} zero admin marker leaks`, noLeak);
		}

		// 2. Dynamic benchmark fidelity against apps/benchmark/results/latest.json
		const homeHtml = htmlByRoute.get("/") ?? "";
		const benchHtml = htmlByRoute.get("/benchmarks") ?? "";
		check(
			"/ HTML contains verified benchmark cold-start reduction",
			homeHtml.includes(String(benchmark.coldStartReductionPct)) && homeHtml.includes(String(benchmark.sektor.totalSessionTokens)),
		);
		check(
			"/benchmarks HTML contains verified benchmark table totals",
			benchHtml.includes(benchmark.baseline.totalSessionTokens.toLocaleString()) &&
				benchHtml.includes(benchmark.sektor.totalSessionTokens.toLocaleString()) &&
				benchHtml.includes(String(benchmark.totalSessionReductionPct)),
		);

		// 3. Beacon present + within <= 1,024 B gzip budget
		check("Sentinel beacon inlined & <= 1024 B gz", homeHtml.includes("/_sektor/telemetry") && gzipSync(SEKTOR_BEACON_SOURCE).byteLength <= PASS2_BUDGETS.beaconGzipBytes);

		// 4. /llms.txt, /llms-full.txt, and Accept: text/markdown
		const llms = await fetch(`${base}/llms.txt`);
		const llmsText = await llms.text();
		check("GET /llms.txt 200", llms.status === 200 && llmsText.startsWith("# Sektor") && llmsText.includes("/benchmarks"));

		const llmsFull = await fetch(`${base}/llms-full.txt`);
		const llmsFullText = await llmsFull.text();
		check("GET /llms-full.txt 200", llmsFull.status === 200 && llmsFullText.length > llmsText.length);

		const mdRes = await fetch(`${base}/`, { headers: { accept: "text/markdown" } });
		const md = await mdRes.text();
		check(
			"GET / Accept: text/markdown returns clean zero-HTML Markdown with resolved facts",
			mdRes.status === 200 &&
				(mdRes.headers.get("content-type") ?? "").startsWith("text/markdown") &&
				md.includes("$0/mo") &&
				!md.includes("{{facts.") &&
				!/<\/?[a-z][^>]*>/i.test(md),
			md.slice(0, 200),
		);

		// 5. Live showcase-state API for /dashboard Live Demo
		const stateRes = await fetch(`${base}/api/showcase-state`);
		const stateBody = (await stateRes.json()) as { ok?: boolean; l0?: { toolCount?: number } };
		check("GET /api/showcase-state 200", stateRes.status === 200 && stateBody.ok === true && stateBody.l0?.toolCount === 5);

		// 6. Telemetry endpoint
		const validTel = await fetch(`${base}/_sektor/telemetry`, {
			method: "POST",
			headers: { "content-type": "text/plain;charset=UTF-8" },
			body: JSON.stringify({ r: "/", s: [{ k: "l", v: 950 }] }),
		});
		check("POST /_sektor/telemetry valid -> 202", validTel.status === 202);

		const badTel = await fetch(`${base}/_sektor/telemetry`, {
			method: "POST",
			body: JSON.stringify({ r: "invalid-route", s: [{ k: "nope" }] }),
		});
		check("POST /_sektor/telemetry malformed -> 400", badTel.status === 400);

		// 7. Real D1 Waitlist API
		const wlCreated = await fetch(`${base}/api/waitlist`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email: "architect@sektor.test", role: "agency", sitesCount: "5-25", company_website: "" }),
		});
		const wlCreatedBody = (await wlCreated.json()) as { status?: string };
		check("POST /api/waitlist valid -> 201 created", wlCreated.status === 201 && wlCreatedBody.status === "created", JSON.stringify(wlCreatedBody));

		const wlDup = await fetch(`${base}/api/waitlist`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email: "architect@sektor.test", role: "agency" }),
		});
		const wlDupBody = (await wlDup.json()) as { status?: string };
		check("POST /api/waitlist duplicate -> 200 already_registered", wlDup.status === 200 && wlDupBody.status === "already_registered", JSON.stringify(wlDupBody));

		const wlInvalid = await fetch(`${base}/api/waitlist`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email: "not-an-email" }),
		});
		check("POST /api/waitlist invalid email -> 400", wlInvalid.status === 400);

		const wlBot = await fetch(`${base}/api/waitlist`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email: "bot@spam.test", company_website: "https://spam.example" }),
		});
		check("POST /api/waitlist filled honeypot -> 400", wlBot.status === 400);
	} catch (error) {
		check("showcase smoke harness", false, error instanceof Error ? error.message : String(error));
	} finally {
		await stop(child);
		rmSync(work, { recursive: true, force: true });
	}

	const failed = results.filter((r) => !r.ok);
	process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, passed: results.length - failed.length, total: results.length, results }, null, 2)}\n`);
	if (failed.length > 0) {
		process.stderr.write(`wrangler log tail:\n${log.join("").split("\n").slice(-30).join("\n")}\n`);
	}
	return failed.length === 0 ? 0 : 1;
}

main().then((code) => {
	process.exitCode = code;
});
