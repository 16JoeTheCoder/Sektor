/**
 * Ephemeral preview server for a built Sektor site, with guaranteed teardown.
 *  - Cloudflare build (`dist/server/wrangler.json`): `wrangler dev` (workerd) on a free
 *    port with a throwaway local D1 seeded from `seed/seed.json` via `emdash seed`;
 *  - Node build (`dist/server/entry.mjs`): `node dist/server/entry.mjs` (HOST/PORT);
 *  - otherwise `astro preview --port`.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface PreviewServer {
	url: string;
	kind: "wrangler" | "node" | "astro";
	stop(): Promise<void>;
	log(): string;
}

export async function freePort(): Promise<number> {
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

function bin(root: string, name: string): string {
	const local = join(root, "node_modules", ".bin", name);
	return existsSync(local) ? local : name;
}

async function stopChild(child: ChildProcess): Promise<void> {
	if (child.pid === undefined || child.exitCode !== null) return;
	const pid = child.pid;
	const exited = new Promise<void>((resolveExit) => child.once("exit", () => resolveExit()));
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

async function waitFor(url: string, child: ChildProcess, timeoutMs: number): Promise<void> {
	const started = Date.now();
	while (Date.now() - started < timeoutMs) {
		if (child.exitCode !== null) throw new Error(`preview server exited early (code ${child.exitCode})`);
		try {
			const response = await fetch(url);
			if (response.status < 500) return;
		} catch {
			// not listening yet
		}
		await new Promise((resolveWait) => setTimeout(resolveWait, 400));
	}
	throw new Error(`preview server did not respond within ${timeoutMs}ms`);
}

function seedLocalD1(root: string, config: string, state: string, work: string): void {
	const seedFile = join(root, "seed", "seed.json");
	const emdashCli = join(root, "node_modules", "emdash", "dist", "cli", "index.mjs");
	if (!existsSync(seedFile) || !existsSync(emdashCli)) return;
	const seedDb = join(work, "seed.db");
	const seeded = spawnSync(process.execPath, [emdashCli, "seed", seedFile, "-d", seedDb], { cwd: root, encoding: "utf8" });
	if (seeded.status !== 0) throw new Error(`emdash seed failed: ${seeded.stderr || seeded.stdout}`);
	const created = spawnSync(bin(root, "wrangler"), ["d1", "execute", "DB", "--local", "--persist-to", state, "--config", config, "--command", "SELECT 1"], { cwd: root, encoding: "utf8" });
	if (created.status !== 0) throw new Error(`wrangler d1 execute failed: ${created.stderr}`);
	const dir = join(state, "v3", "d1", "miniflare-D1DatabaseObject");
	const file = readdirSync(dir).find((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite");
	if (!file) throw new Error("local D1 database was not created");
	for (const suffix of ["-wal", "-shm"]) rmSync(join(dir, `${file}${suffix}`), { force: true });
	copyFileSync(seedDb, join(dir, file));
}

export async function startPreview(root: string, options: { timeoutMs?: number } = {}): Promise<PreviewServer> {
	const port = await freePort();
	const url = `http://127.0.0.1:${port}`;
	const work = mkdtempSync(join(tmpdir(), "sektor-preview-"));
	const output: string[] = [];
	let child: ChildProcess;
	let kind: PreviewServer["kind"];
	const wranglerConfig = join(root, "dist", "server", "wrangler.json");
	const nodeEntry = join(root, "dist", "server", "entry.mjs");
	const common = { cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"] };
	try {
		if (existsSync(wranglerConfig)) {
			kind = "wrangler";
			const state = join(work, "state");
			seedLocalD1(root, wranglerConfig, state, work);
			child = spawn(bin(root, "wrangler"), ["dev", "--local", "--persist-to", state, "--config", wranglerConfig, "--port", String(port), "--ip", "127.0.0.1", "--show-interactive-dev-session=false"], { ...common, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } });
		} else if (existsSync(nodeEntry)) {
			kind = "node";
			child = spawn(process.execPath, [nodeEntry], { ...common, env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) } });
		} else {
			kind = "astro";
			child = spawn(bin(root, "astro"), ["preview", "--port", String(port), "--host", "127.0.0.1"], { ...common, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" } });
		}
	} catch (error) {
		rmSync(work, { recursive: true, force: true });
		throw error;
	}
	child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
	child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
	const stop = async () => {
		await stopChild(child);
		rmSync(work, { recursive: true, force: true });
	};
	try {
		await waitFor(`${url}/`, child, options.timeoutMs ?? 120_000);
	} catch (error) {
		await stop();
		throw new Error(`${error instanceof Error ? error.message : String(error)}\n${output.join("").split("\n").slice(-20).join("\n")}`);
	}
	return { url, kind, stop, log: () => output.join("") };
}
