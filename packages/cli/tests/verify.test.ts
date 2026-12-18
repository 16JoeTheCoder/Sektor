/**
 * `sektor verify` against an intentionally defective page (served over real HTTP):
 * horizontal overflow + broken image + unlabeled button must exit 1 with exact compact
 * failure tags, and every route report must stay within the 150-token budget.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PASS2_BUDGETS, estimateTokens, type VisualOracleReport } from "@sektor/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const cliBin = resolve(here, "../dist/cli.js");
const fixture = readFileSync(join(here, "fixtures", "defective.html"), "utf8");
let server: Server;
let base = "";

beforeAll(async () => {
	server = createServer((request, response) => {
		if (request.url === "/defective") {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			response.end(fixture);
			return;
		}
		response.writeHead(404, { "content-type": "text/plain" });
		response.end("not found");
	});
	await new Promise<void>((ready) => server.listen(0, "127.0.0.1", () => ready()));
	const address = server.address();
	base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

afterAll(async () => {
	await new Promise<void>((done) => server.close(() => done()));
});

describe("sektor verify — visual oracle", () => {
	it("fails a defective page with exact compact tags", async () => {
		// Async spawn: the fixture server lives in this process, so the event loop must stay free.
		const result = await new Promise<{ status: number | null; stdout: string }>((done) => {
			const child = spawn(process.execPath, [cliBin, "verify", "--url", base, "--routes", "/defective", "--json"], { stdio: ["ignore", "pipe", "inherit"] });
			let stdout = "";
			child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
			child.on("exit", (status) => done({ status, stdout }));
		});
		expect(result.status).toBe(1);
		const report = JSON.parse(result.stdout) as { ok: boolean; routes: VisualOracleReport[]; tokens: number[] };
		expect(report.ok).toBe(false);
		const route = report.routes[0];
		if (!route) throw new Error("no route report");
		expect(route.failures).toEqual(expect.arrayContaining(["overflow-x:1225px@375px", "overflow-x:320px@1280px", "broken-img:1@375px", "broken-img:1@1280px", "aria:unlabeled:1"]));
		expect(route.desktop.brokenImages).toBe(1);
		expect(route.mobile.overflow).toBe(1225);
		expect(route.ariaIssues).toBeGreaterThanOrEqual(1);
		expect(route.launchScore).toBeLessThan(85);
		expect(report.tokens[0]).toBeLessThanOrEqual(PASS2_BUDGETS.visualOracleTokens);
		expect(estimateTokens(route)).toBeLessThanOrEqual(PASS2_BUDGETS.visualOracleTokens);
	});
});
