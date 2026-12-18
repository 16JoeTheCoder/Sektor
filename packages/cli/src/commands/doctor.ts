/**
 * `sektor doctor [--url <http://...>] [--token <bearer>] [--json]`
 * Static repo checks (no network): @astrojs/cloudflare pinned to 14.x (15.x is fatal:
 * it rejects wrangler.jsonc), wrangler.jsonc present with no conflicting wrangler.toml,
 * `imageService: "passthrough"`, every section has all five files + Preview parity,
 * `.cms-brain/` JSON valid, Sentinel beacon <= 1,024 B gz, Node >= 22.
 * Live checks with --url: /llms.txt, Accept: text/markdown, /_sektor/telemetry; with
 * --token: `sektor__site_brief` over MCP (scope mcp:tools:sektor) with L0 <= 420 tokens
 * and exactly 5 sektor__ tools in tools/list.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import { PASS2_BUDGETS, errorMessage, estimateTokens } from "@sektor/core";
import { SECTION_FILES, SEKTOR_BEACON_SOURCE } from "@sektor/plugin";
import { BRAIN_FILES, BrainDecisionSchema, BrainPlaybookSchema, BrainSyncStateSchema, BrainTombstoneSchema } from "@sektor/plugin/brain";
import { BlueprintDefinitionSchema } from "@sektor/core";
import { z } from "zod";

import { checkPreviewParity } from "../lib/parity.js";

export interface DoctorCheck {
	name: string;
	ok: boolean;
	fatal?: boolean;
	detail: string;
}

export interface DoctorReport {
	ok: boolean;
	root: string;
	checks: DoctorCheck[];
}

export interface DoctorOptions {
	root: string;
	url?: string;
	token?: string;
}

function readJson(path: string): unknown {
	return JSON.parse(readFileSync(path, "utf8"));
}

function majorOf(spec: string): number | null {
	const match = /(\d+)(?:\.\d+)?/.exec(spec.replace(/^workspace:/, ""));
	return match ? Number(match[1]) : null;
}

function staticChecks(root: string): DoctorCheck[] {
	const checks: DoctorCheck[] = [];
	const add = (name: string, ok: boolean, detail: string, fatal = false) => checks.push({ name, ok, detail, ...(fatal && !ok ? { fatal: true } : {}) });

	// 1. Adapter pin.
	const pkgPath = join(root, "package.json");
	if (!existsSync(pkgPath)) add("package.json", false, "missing", true);
	else {
		const pkg = readJson(pkgPath) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
		const spec = pkg.dependencies?.["@astrojs/cloudflare"] ?? pkg.devDependencies?.["@astrojs/cloudflare"];
		const installedPath = join(root, "node_modules", "@astrojs", "cloudflare", "package.json");
		const installed = existsSync(installedPath) ? String((readJson(installedPath) as { version?: string }).version ?? "") : null;
		const specMajor = spec ? majorOf(spec) : null;
		const installedMajor = installed ? majorOf(installed) : null;
		add(
			"@astrojs/cloudflare pinned to 14.x",
			specMajor === 14 && (installedMajor === null || installedMajor === 14),
			`declared ${spec ?? "none"}, installed ${installed ?? "not installed"}${specMajor === 15 || installedMajor === 15 ? " — 15.x rejects wrangler.jsonc" : ""}`,
			true,
		);
	}

	// 2. Wrangler config.
	const jsonc = existsSync(join(root, "wrangler.jsonc"));
	const toml = existsSync(join(root, "wrangler.toml"));
	add("wrangler.jsonc is the single config", jsonc && !toml, `${jsonc ? "wrangler.jsonc ✓" : "wrangler.jsonc missing"}${toml ? ", conflicting wrangler.toml present" : ""}`, true);

	// 3. Images passthrough (Workers Free, no Images binding).
	const astroConfig = ["astro.config.mjs", "astro.config.ts", "astro.config.js"].map((file) => join(root, file)).find((file) => existsSync(file));
	const passthrough = astroConfig ? /imageService\s*:\s*["']passthrough["']/.test(readFileSync(astroConfig, "utf8")) : false;
	add("images: passthrough", passthrough, astroConfig ? (passthrough ? "imageService: passthrough" : "imageService is not passthrough") : "astro.config missing");

	// 4. Section files + preview parity.
	const sectionsDir = join(root, "src", "sections");
	const types = existsSync(sectionsDir) ? readdirSync(sectionsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort() : [];
	const missing = types.flatMap((type) => Object.values(SECTION_FILES).filter((file) => !existsSync(join(sectionsDir, type, file))).map((file) => `${type}/${file}`));
	add("section files complete", types.length > 0 && missing.length === 0, types.length === 0 ? "no sections" : missing.length === 0 ? `${types.length} sections × 5 files` : `missing ${missing.join(", ")}`);
	try {
		const parity = checkPreviewParity(root, types);
		const drifted = parity.filter((result) => !result.ok).map((result) => result.sectionType);
		add("Preview.tsx parity", drifted.length === 0, drifted.length === 0 ? `${parity.length}/${types.length} sections in parity` : `drifted: ${drifted.join(", ")}`);
	} catch (error) {
		add("Preview.tsx parity", false, errorMessage(error));
	}

	// 5. .cms-brain/ JSON.
	const brain = join(root, ".cms-brain");
	const schemas: Array<[string, z.ZodType, boolean]> = [
		[BRAIN_FILES.decisions, z.array(BrainDecisionSchema), true],
		[BRAIN_FILES.playbooks, z.array(BrainPlaybookSchema), true],
		[BRAIN_FILES.blueprints, z.array(BlueprintDefinitionSchema), true],
		[BRAIN_FILES.facts, z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])), true],
		[BRAIN_FILES.tombstones, z.array(BrainTombstoneSchema), false],
		[BRAIN_FILES.state, BrainSyncStateSchema, false],
	];
	const problems: string[] = [];
	for (const [file, schema, required] of schemas) {
		const path = join(brain, file);
		if (!existsSync(path)) {
			if (required) problems.push(`${file} missing`);
			continue;
		}
		try {
			const parsed = schema.safeParse(readJson(path));
			if (!parsed.success) problems.push(`${file}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
		} catch (error) {
			problems.push(`${file}: ${errorMessage(error)}`);
		}
	}
	add(".cms-brain/ JSON valid", problems.length === 0, problems.length === 0 ? "decisions, playbooks, blueprints, facts valid" : problems.join("; "));

	// 6. Beacon budget + runtime.
	const beaconBytes = gzipSync(SEKTOR_BEACON_SOURCE).byteLength;
	add("Sentinel beacon <= 1,024 B gzip", beaconBytes <= PASS2_BUDGETS.beaconGzipBytes, `${beaconBytes} B gzip`);
	const nodeMajor = Number(process.versions.node.split(".")[0]);
	add("Node.js >= 22", nodeMajor >= 22, `node ${process.versions.node}`);
	return checks;
}

async function parseMcpResponse(response: Response): Promise<Record<string, unknown>> {
	const text = await response.text();
	const contentType = response.headers.get("content-type") ?? "";
	if (contentType.includes("text/event-stream")) {
		const data = text
			.split("\n")
			.filter((line) => line.startsWith("data:"))
			.map((line) => line.slice(5).trim())
			.filter(Boolean)
			.pop();
		return data ? (JSON.parse(data) as Record<string, unknown>) : {};
	}
	return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

async function liveChecks(url: string, token: string | undefined): Promise<DoctorCheck[]> {
	const checks: DoctorCheck[] = [];
	const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
	const at = (path: string) => new URL(path, url).toString();
	const guard = async (name: string, run: () => Promise<void>) => {
		try {
			await run();
		} catch (error) {
			add(name, false, errorMessage(error));
		}
	};
	await guard("/llms.txt 200", async () => {
		const response = await fetch(at("/llms.txt"));
		const body = await response.text();
		add("/llms.txt 200", response.status === 200 && body.startsWith("# "), `HTTP ${response.status}`);
	});
	await guard("Accept: text/markdown", async () => {
		const response = await fetch(at("/"), { headers: { accept: "text/markdown" } });
		const body = await response.text();
		const ok = response.status === 200 && (response.headers.get("content-type") ?? "").startsWith("text/markdown") && !/<\/?[a-z][^>]*>/i.test(body) && !body.includes("{{facts.");
		add("Accept: text/markdown", ok, `HTTP ${response.status} ${response.headers.get("content-type") ?? ""}`);
	});
	await guard("/_sektor/telemetry accepts pings", async () => {
		// A good LCP is not an anomaly: accepted by the endpoint, never stored.
		const response = await fetch(at("/_sektor/telemetry"), { method: "POST", body: JSON.stringify({ r: "/", s: [{ k: "l", v: 900 }] }) });
		add("/_sektor/telemetry accepts pings", response.status === 202, `HTTP ${response.status}`);
	});
	if (token) {
		await guard("sektor__site_brief over MCP", async () => {
			const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
			const rpc = async (id: number, method: string, params: Record<string, unknown>) =>
				parseMcpResponse(await fetch(at("/_emdash/api/mcp"), { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }));
			await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "sektor-doctor", version: "0.2.0" } });
			const list = await rpc(2, "tools/list", {});
			const tools = ((list.result as { tools?: Array<{ name: string }> } | undefined)?.tools ?? []).map((tool) => tool.name).filter((name) => name.startsWith("sektor__"));
			add("exactly 5 sektor__ MCP tools", tools.length === 5, tools.join(", ") || "none visible (enable plugin MCP tools + mcp:tools:sektor scope)");
			const called = await rpc(3, "tools/call", { name: "sektor__site_brief", arguments: {} });
			const content = (called.result as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text;
			const payload = content ? (JSON.parse(content) as { brief?: unknown }) : undefined;
			const tokens = payload?.brief ? estimateTokens(payload.brief) : null;
			add("sektor__site_brief L0 <= 420 tokens", tokens !== null && tokens <= PASS2_BUDGETS.l0BriefTokens, tokens === null ? `no brief (${JSON.stringify(called.error ?? called).slice(0, 160)})` : `${tokens} tokens`);
		});
	}
	return checks;
}

export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
	const root = resolve(options.root);
	const checks = staticChecks(root);
	if (options.url) checks.push(...(await liveChecks(options.url, options.token)));
	return { ok: checks.every((check) => check.ok), root, checks };
}

export function formatDoctorReport(report: DoctorReport): string {
	const lines = report.checks.map((check) => `${check.ok ? "✓" : check.fatal ? "✕ FATAL" : "✕"} ${check.name} — ${check.detail}`);
	lines.push(report.ok ? "sektor doctor: OK" : "sektor doctor: PROBLEMS FOUND");
	return lines.join("\n");
}
