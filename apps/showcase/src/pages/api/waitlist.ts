/**
 * Real D1 waitlist endpoint (`POST /api/waitlist`) for Sektor Cloud early access.
 * - Idempotent `sektor_waitlist` table via EmDash's `getDb()`
 * - Strict Zod email/useCase validation
 * - Hidden honeypot (`company_website`) hard rejection (400)
 * - In-isolate sliding-window rate limit
 * - 201 `{ status: "created" }` on first signup; 200 `{ status: "already_registered" }` on duplicate email
 */
import { createKyselyDriver } from "@sektor/plugin";
import type { APIRoute } from "astro";
import { getDb } from "emdash/runtime";
import { z } from "zod";

export const prerender = false;

const WaitlistPayloadSchema = z
	.object({
		email: z.preprocess(
			(val) => (typeof val === "string" ? val.trim() : val),
			z.email("Please enter a valid work email.").max(254),
		),
		role: z.string().trim().max(80).optional(),
		sitesCount: z.string().trim().max(40).optional(),
		company_website: z.string().max(256).optional(),
	})
	.strict();

const MAX_BODY_BYTES = 4_096;
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 20;
const rateBucket = new Map<string, number[]>();

function clientIpFrom(request: Request): string {
	const cfIp = request.headers.get("cf-connecting-ip")?.trim();
	if (cfIp && cfIp.length <= 64) return cfIp;
	const xff = request.headers.get("x-forwarded-for");
	if (xff) {
		const first = xff.split(",")[0]?.trim();
		if (first && first.length <= 64) return first;
	}
	return "local";
}

function isRateLimited(ip: string, nowMs: number): boolean {
	if (rateBucket.size > 512) {
		for (const [key, timestamps] of rateBucket.entries()) {
			const fresh = timestamps.filter((ts) => nowMs - ts < WINDOW_MS);
			if (fresh.length === 0) rateBucket.delete(key);
			else rateBucket.set(key, fresh);
		}
	}
	const hits = (rateBucket.get(ip) ?? []).filter((ts) => nowMs - ts < WINDOW_MS);
	if (hits.length >= MAX_PER_WINDOW) {
		rateBucket.set(ip, hits);
		return true;
	}
	hits.push(nowMs);
	rateBucket.set(ip, hits);
	return false;
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
		},
	});
}

export const POST: APIRoute = async ({ request }) => {
	const clientIp = clientIpFrom(request);
	if (isRateLimited(clientIp, Date.now())) {
		return jsonResponse({ ok: false, code: "RATE_LIMITED", message: "Too many waitlist requests. Try again shortly." }, 429);
	}

	const declaredLen = Number(request.headers.get("content-length") ?? "0");
	if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
		return jsonResponse({ ok: false, code: "PAYLOAD_TOO_LARGE", message: "Payload exceeds 4 KB limit." }, 413);
	}

	let raw: unknown;
	try {
		const text = await request.text();
		if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
			return jsonResponse({ ok: false, code: "PAYLOAD_TOO_LARGE", message: "Payload exceeds 4 KB limit." }, 413);
		}
		raw = JSON.parse(text);
	} catch {
		return jsonResponse({ ok: false, code: "BAD_JSON", message: "Request body must be valid JSON." }, 400);
	}

	const parsed = WaitlistPayloadSchema.safeParse(raw);
	if (!parsed.success) {
		return jsonResponse(
			{
				ok: false,
				code: "VALIDATION_ERROR",
				message: parsed.error.issues[0]?.message ?? "Invalid waitlist payload.",
			},
			400,
		);
	}

	// Reject bot submissions that fill the hidden honeypot field
	if (parsed.data.company_website && parsed.data.company_website.trim().length > 0) {
		return jsonResponse({ ok: false, code: "HONEYPOT_TRIGGERED", message: "Submission rejected." }, 400);
	}

	const email = parsed.data.email.toLowerCase();
	const role = parsed.data.role ?? "builder";
	const sitesCount = parsed.data.sitesCount ?? "1-5";
	const nowIso = new Date().toISOString();

	const driver = createKyselyDriver(await getDb());
	await driver.run(`
		CREATE TABLE IF NOT EXISTS sektor_waitlist (
			email TEXT PRIMARY KEY,
			role TEXT NOT NULL DEFAULT 'builder',
			sites_count TEXT NOT NULL DEFAULT '1-5',
			created_at TEXT NOT NULL
		)
	`);

	const insertResult = await driver.run(
		`INSERT OR IGNORE INTO sektor_waitlist (email, role, sites_count, created_at) VALUES (?, ?, ?, ?)`,
		[email, role, sitesCount, nowIso],
	);
	if (insertResult.changes === 0) {
		return jsonResponse({ ok: true, status: "already_registered", email }, 200);
	}

	return jsonResponse({ ok: true, status: "created", email, createdAt: nowIso }, 201);
};
