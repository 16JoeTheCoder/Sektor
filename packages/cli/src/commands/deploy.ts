/**
 * `sektor deploy --preflight [--remote] [--execute] [--skip-build] [--json]`
 *
 * Separates CI-safe Offline Static Checks (zero Cloudflare login required) from
 * Remote Cloudflare Checks (`--remote` or `--execute` only).
 * Prints exact ordered cutover commands (`emdash secrets generate`, `wrangler secret put`,
 * `wrangler deploy`) and optionally executes `npx wrangler deploy` when `--execute` is passed.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { errorMessage } from "@sektor/core";

import { findPlaceholderBindings, readWranglerConfig, type PlaceholderBinding } from "../lib/wrangler-jsonc.js";
import { checkRemoteWranglerSecret, runDoctor, type DoctorCheck } from "./doctor.js";
import { runValidate } from "./validate.js";

export interface DeployPreflightOptions {
	root: string;
	remote?: boolean;
	execute?: boolean;
	skipBuild?: boolean;
}

export interface PreflightCheck {
	name: string;
	phase: "offline" | "remote";
	ok: boolean;
	detail: string;
}

export interface DeployPreflightReport {
	ok: boolean;
	root: string;
	mode: "offline" | "remote";
	executed: boolean;
	checks: PreflightCheck[];
	blocking: string[];
	placeholders: PlaceholderBinding[];
	commands: string[];
	deployOutput?: string;
}

const ORDERED_DEPLOY_COMMANDS = [
	"npx emdash secrets generate",
	"npx wrangler secret put EMDASH_ENCRYPTION_KEY",
	"npx wrangler deploy",
];

function checkMigrationsIntegrity(root: string): PreflightCheck {
	const migrationsJson = join(root, ".emdash", "migrations.json");
	if (!existsSync(migrationsJson)) {
		return {
			name: ".emdash/migrations.json integrity",
			phase: "offline",
			ok: false,
			detail: ".emdash/migrations.json missing — run `corepack pnpm run build` or `astro sync` first",
		};
	}
	try {
		const raw = JSON.parse(readFileSync(migrationsJson, "utf8")) as unknown;
		const valid = raw !== null && typeof raw === "object" && (Array.isArray(raw) ? raw.length > 0 : Object.keys(raw as Record<string, unknown>).length > 0);
		return {
			name: ".emdash/migrations.json integrity",
			phase: "offline",
			ok: valid,
			detail: valid ? ".emdash/migrations.json valid" : ".emdash/migrations.json is empty",
		};
	} catch (error) {
		return {
			name: ".emdash/migrations.json integrity",
			phase: "offline",
			ok: false,
			detail: `invalid JSON: ${errorMessage(error)}`,
		};
	}
}

export async function runDeployPreflight(options: DeployPreflightOptions): Promise<DeployPreflightReport> {
	const root = resolve(options.root);
	const remote = options.remote === true || options.execute === true;
	const checks: PreflightCheck[] = [];
	const blocking: string[] = [];
	let placeholders: PlaceholderBinding[] = [];

	const record = (check: PreflightCheck) => {
		checks.push(check);
		if (!check.ok) blocking.push(`${check.name}: ${check.detail}`);
	};

	// 1. Offline doctor checks (anti-bypass, EMDASH_SITE_URL hostname-lock, etc.)
	const doctor = await runDoctor({ root, remote: false, prod: false });
	const failedDoctor = doctor.checks.filter((c: DoctorCheck) => !c.ok);
	record({
		name: "sektor doctor (offline)",
		phase: "offline",
		ok: doctor.ok,
		detail: doctor.ok
			? `${doctor.checks.length}/${doctor.checks.length} checks passed`
			: failedDoctor.map((c) => `${c.name} (${c.detail})`).join("; "),
	});

	// 2. + 3. sektor validate + site build (runs BEFORE migrations check so fresh checkouts generate `.emdash/migrations.json`)
	const validate = await runValidate({ root, skipBuild: options.skipBuild === true });
	record({
		name: "sektor validate",
		phase: "offline",
		ok: validate.ok,
		detail: validate.ok
			? `${validate.sections.length} section(s) valid, theme APCA ok, admin isolation clean`
			: validate.errors.slice(0, 5).join("; "),
	});
	if (validate.build.ran) {
		record({
			name: "site build",
			phase: "offline",
			ok: validate.build.ok,
			detail: validate.build.ok ? `built in ${Math.round(validate.build.durationMs / 1000)}s` : "astro build failed",
		});
	}

	// 4. .emdash/migrations.json integrity (checked after build so fresh clones succeed)
	record(checkMigrationsIntegrity(root));

	// 5. wrangler.jsonc placeholder binding check
	try {
		const wrangler = readWranglerConfig(root);
		if (!wrangler) {
			record({
				name: "wrangler.jsonc bindings",
				phase: "offline",
				ok: false,
				detail: "wrangler.jsonc missing",
			});
		} else {
			placeholders = findPlaceholderBindings(wrangler.config);
			record({
				name: "wrangler.jsonc bindings",
				phase: "offline",
				ok: placeholders.length === 0,
				detail:
					placeholders.length === 0
						? "D1 database_id and KV id bindings populated"
						: `placeholder/empty binding(s): ${placeholders.map((p) => `${p.kind}:${p.binding}.${p.field}=${p.value || '""'}`).join(", ")}`,
			});
		}
	} catch (error) {
		record({
			name: "wrangler.jsonc bindings",
			phase: "offline",
			ok: false,
			detail: `failed to parse wrangler.jsonc: ${errorMessage(error)}`,
		});
	}

	// 6. Remote Cloudflare secret check (ONLY when --remote or --execute is passed)
	if (remote) {
		const secretCheck = checkRemoteWranglerSecret(root, "EMDASH_ENCRYPTION_KEY");
		record({
			name: "remote EMDASH_ENCRYPTION_KEY secret",
			phase: "remote",
			ok: secretCheck.ok,
			detail: secretCheck.detail,
		});
	}

	const allOk = checks.every((c) => c.ok);
	let executed = false;
	let deployOutput: string | undefined;

	if (options.execute && allOk) {
		const wranglerBin = join(root, "node_modules", ".bin", "wrangler");
		const cmd = existsSync(wranglerBin) ? wranglerBin : "npx";
		const args = existsSync(wranglerBin) ? ["deploy"] : ["wrangler", "deploy"];
		const res = spawnSync(cmd, args, { cwd: root, encoding: "utf8" });
		executed = true;
		deployOutput = `${res.stdout ?? ""}${res.stderr ?? ""}`.trim();
		const deployOk = res.status === 0;
		record({
			name: "wrangler deploy",
			phase: "remote",
			ok: deployOk,
			detail: deployOk ? "Cloudflare Worker deployed" : `wrangler deploy exited ${res.status ?? "signal"}`,
		});
	}

	return {
		ok: checks.every((c) => c.ok),
		root,
		mode: remote ? "remote" : "offline",
		executed,
		checks,
		blocking,
		placeholders,
		commands: [...ORDERED_DEPLOY_COMMANDS],
		...(deployOutput !== undefined ? { deployOutput } : {}),
	};
}

export function formatDeployPreflightReport(report: DeployPreflightReport): string {
	const lines = [`sektor deploy --preflight (${report.mode}) — ${report.root}`];
	for (const check of report.checks) {
		lines.push(`${check.ok ? "✓" : "✕"} [${check.phase}] ${check.name} — ${check.detail}`);
	}
	lines.push("", "Ordered Cloudflare cutover commands:");
	for (const cmd of report.commands) lines.push(`  $ ${cmd}`);
	if (report.deployOutput) {
		lines.push("", report.deployOutput);
	}
	lines.push(report.ok ? "sektor deploy preflight: READY" : `sektor deploy preflight: BLOCKED (${report.blocking.length})`);
	return lines.join("\n");
}
