#!/usr/bin/env node
/**
 * sektor — deterministic, non-interactive CLI for coding agents.
 * Exit codes: 0 pass, 1 fail, 2 usage error. `--json` prints machine-readable output.
 */
import { parseArgs } from "node:util";

import { errorMessage } from "@sektor/core";

import { formatAdoptReport, runAdopt } from "./commands/adopt.js";
import { formatBrainReport, runBrainSync } from "./commands/brain.js";
import { formatDeployPreflightReport, runDeployPreflight } from "./commands/deploy.js";
import { formatDoctorReport, runDoctor } from "./commands/doctor.js";
import { initSection } from "./commands/init-section.js";
import { formatMediaIngestReport, runMediaIngest } from "./commands/media.js";
import { formatSyncReport, runSync } from "./commands/sync.js";
import { formatValidateReport, runValidate } from "./commands/validate.js";
import { formatVerifyReport, runVerify } from "./commands/verify.js";

const USAGE = `sektor <command> [options]

Commands:
  validate [--json] [--skip-build] [--root <dir>]
  brain sync [--direction push|pull|both] [--db <path> | --url <siteUrl>] [--token <t>] [--dir <dir>] [--force] [--json]
  media ingest <dir> [--url <siteUrl>] [--token <bearer>] [--db <sqlitePath>] [--rewrite-public] [--max-mb <10>] [--include-meta] [--dry-run] [--json]
  sync <push|pull> [--db <sqlitePath>] [--url <siteUrl>] [--token <bearer>] [--dry-run] [--force] [--json]
  deploy --preflight [--remote] [--execute] [--skip-build] [--json]
  adopt [--dir <path>] [--images-only] [--db <sqlitePath>] [--dry-run] [--json]
  init-section <type-slug> [--root <dir>] [--json]
  verify [--url <http://...>] [--routes /,/pricing] [--baseline <dir>] [--update-baseline] [--threshold <0..100>] [--json]
  doctor [--url <http://...>] [--token <bearer>] [--db <path>] [--prod] [--remote] [--json]
`;

async function main(argv: string[]): Promise<number> {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			json: { type: "boolean", default: false },
			"skip-build": { type: "boolean", default: false },
			root: { type: "string" },
			direction: { type: "string", default: "both" },
			db: { type: "string" },
			url: { type: "string" },
			token: { type: "string" },
			dir: { type: "string" },
			force: { type: "boolean", default: false },
			routes: { type: "string" },
			baseline: { type: "string" },
			"update-baseline": { type: "boolean", default: false },
			threshold: { type: "string" },
			"rewrite-public": { type: "boolean", default: false },
			"max-mb": { type: "string" },
			"include-meta": { type: "boolean", default: false },
			"dry-run": { type: "boolean", default: false },
			"images-only": { type: "boolean", default: false },
			preflight: { type: "boolean", default: false },
			remote: { type: "boolean", default: false },
			prod: { type: "boolean", default: false },
			execute: { type: "boolean", default: false },
			help: { type: "boolean", short: "h", default: false },
		},
	});
	const root = values.root ?? process.cwd();
	const [command, sub, arg] = positionals;
	const emit = (json: unknown, text: string) => process.stdout.write(`${values.json ? JSON.stringify(json, null, 2) : text}\n`);

	if (values.help || !command) {
		process.stdout.write(USAGE);
		return command ? 0 : 2;
	}
	if (command === "validate") {
		const report = await runValidate({ root, skipBuild: values["skip-build"] });
		emit(report, formatValidateReport(report));
		return report.ok ? 0 : 1;
	}
	if (command === "brain" && sub === "sync") {
		const direction = values.direction;
		if (direction !== "push" && direction !== "pull" && direction !== "both") {
			process.stderr.write(`--direction must be push, pull or both (got ${direction})\n`);
			return 2;
		}
		if (values.db && values.url) {
			process.stderr.write("Pass either --db or --url, not both\n");
			return 2;
		}
		const report = await runBrainSync({
			root,
			direction,
			force: values.force,
			...(values.db ? { db: values.db } : {}),
			...(values.url ? { url: values.url } : {}),
			...(values.token ? { token: values.token } : {}),
			...(values.dir ? { dir: values.dir } : {}),
		});
		emit(report, formatBrainReport(report));
		return report.ok ? 0 : 1;
	}
	if (command === "media" && sub === "ingest") {
		const targetDir = arg ?? values.dir;
		if (!targetDir) {
			process.stderr.write("Usage: sektor media ingest <dir> [--url <siteUrl>] [--token <bearer>] [--db <sqlitePath>] [--rewrite-public] [--max-mb <10>] [--dry-run] [--json]\n");
			return 2;
		}
		const maxMb = values["max-mb"] === undefined ? 10 : Number(values["max-mb"]);
		if (!Number.isFinite(maxMb) || maxMb <= 0) {
			process.stderr.write("--max-mb must be a positive number\n");
			return 2;
		}
		const report = await runMediaIngest({
			root,
			dir: targetDir,
			rewritePublic: values["rewrite-public"],
			maxMb,
			includeMeta: values["include-meta"],
			dryRun: values["dry-run"],
			...(values.url ? { url: values.url } : {}),
			...(values.token ? { token: values.token } : {}),
			...(values.db ? { db: values.db } : {}),
		});
		emit(report, formatMediaIngestReport(report));
		return report.ok ? 0 : 1;
	}
	if (command === "sync") {
		if (sub !== "push" && sub !== "pull") {
			process.stderr.write("Usage: sektor sync <push|pull> [--db <sqlitePath>] [--url <siteUrl>] [--token <bearer>] [--dry-run] [--force] [--json]\n");
			return 2;
		}
		if (values.db && values.url) {
			process.stderr.write("Pass either --db or --url, not both\n");
			return 2;
		}
		const report = await runSync({
			root,
			direction: sub,
			dryRun: values["dry-run"],
			force: values.force,
			...(values.db ? { db: values.db } : {}),
			...(values.url ? { url: values.url } : {}),
			...(values.token ? { token: values.token } : {}),
		});
		emit(report, formatSyncReport(report));
		return report.ok ? 0 : 1;
	}
	if (command === "deploy") {
		if (!values.preflight && !values.execute) {
			process.stderr.write("Usage: sektor deploy --preflight [--remote] [--execute] [--json]\n");
			return 2;
		}
		const report = await runDeployPreflight({
			root,
			remote: values.remote,
			execute: values.execute,
			skipBuild: values["skip-build"],
		});
		emit(report, formatDeployPreflightReport(report));
		return report.ok ? 0 : 1;
	}
	if (command === "adopt") {
		const report = await runAdopt({
			root,
			imagesOnly: values["images-only"],
			dryRun: values["dry-run"],
			...(values.dir ? { dir: values.dir } : {}),
			...(values.db ? { db: values.db } : {}),
			...(values.url ? { url: values.url } : {}),
			...(values.token ? { token: values.token } : {}),
		});
		emit(report, formatAdoptReport(report));
		return report.ok ? 0 : 1;
	}
	if (command === "verify") {
		const threshold = values.threshold === undefined ? 85 : Number(values.threshold);
		if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
			process.stderr.write("--threshold must be a number between 0 and 100\n");
			return 2;
		}
		const routes = (values.routes ?? "/").split(",").map((route) => route.trim()).filter((route) => route.startsWith("/"));
		const report = await runVerify({
			root,
			routes,
			threshold,
			updateBaseline: values["update-baseline"],
			...(values.url ? { url: values.url } : {}),
			...(values.baseline ? { baseline: values.baseline } : {}),
		});
		emit(report, formatVerifyReport(report));
		return report.ok ? 0 : 1;
	}
	if (command === "doctor") {
		const token = values.token ?? process.env.SEKTOR_TOKEN;
		const report = await runDoctor({
			root,
			prod: values.prod,
			remote: values.remote,
			...(values.url ? { url: values.url } : {}),
			...(token ? { token } : {}),
			...(values.db ? { db: values.db } : {}),
		});
		emit(report, formatDoctorReport(report));
		return report.ok ? 0 : 1;
	}
	if (command === "init-section") {
		const slug = sub ?? arg;
		if (!slug) {
			process.stderr.write("Usage: sektor init-section <type-slug>\n");
			return 2;
		}
		const result = initSection(root, slug);
		emit(
			result,
			result.ok
				? `Created ${result.dir}\n  ${result.files.join("\n  ")}\nNext: edit schema.ts, then run \`sektor validate\`.`
				: `error: ${result.error ?? "unknown"}`,
		);
		return result.ok ? 0 : 1;
	}
	process.stderr.write(`Unknown command: ${positionals.join(" ")}\n${USAGE}`);
	return 2;
}

main(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(error: unknown) => {
		process.stderr.write(`sektor: ${errorMessage(error)}\n`);
		process.exitCode = 1;
	},
);
