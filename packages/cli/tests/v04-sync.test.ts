import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { openNodeSqlite } from "@sektor/plugin/sql/node";
import { afterEach, describe, expect, it } from "vitest";

import { runAdopt } from "../src/commands/adopt.js";
import { runDeployPreflight } from "../src/commands/deploy.js";
import { runDoctor } from "../src/commands/doctor.js";
import { runMediaIngest } from "../src/commands/media.js";
import { runSync } from "../src/commands/sync.js";
import { resolveDefaultSqlitePath, resolveLocalUploadsDir } from "../src/lib/astro-paths.js";
import { scanAstroPages } from "../src/lib/static-pages.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const STARTER_DIR = resolve(HERE, "../../../templates/starter");

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function makePngBytes(width: number, height: number, extraByte = 0): Uint8Array {
	const buf = new Uint8Array(25);
	buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	buf.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
	const view = new DataView(buf.buffer);
	view.setUint32(16, width, false);
	view.setUint32(20, height, false);
	buf[24] = extraByte;
	return buf;
}

function createStarterFixture(prefix: string): string {
	const root = makeTempDir(prefix);
	for (const rel of ["package.json", "astro.config.mjs", "wrangler.jsonc", "tsconfig.json", "src", "public", "seed", ".cms-brain", ".emdash"]) {
		const src = join(STARTER_DIR, rel);
		if (existsSync(src)) {
			cpSync(src, join(root, rel), { recursive: true });
		}
	}
	return root;
}

describe("Sektor v0.4.0 CLI Zero-Drift Commands (V4-T1..V4-T4)", () => {
	it("V4-T1 — sektor media ingest parses pure-TS dimensions, deduplicates SHA-256, skips oversized/meta, populates index, and rewrites seed.json safely", async () => {
		const root = makeTempDir("sektor-v4-media-");
		mkdirSync(join(root, "public", "images"), { recursive: true });
		mkdirSync(join(root, "seed"), { recursive: true });

		const heroPng = makePngBytes(1280, 720, 1);
		writeFileSync(join(root, "public", "images", "hero.png"), heroPng);
		writeFileSync(join(root, "public", "images", "hero-duplicate.png"), heroPng); // byte-identical duplicate
		writeFileSync(
			join(root, "public", "images", "diagram.svg"),
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400"><rect width="600" height="400" /></svg>`,
		);
		// Meta files that must be skipped by default
		writeFileSync(join(root, "public", "favicon.svg"), `<svg viewBox="0 0 32 32"></svg>`);
		writeFileSync(join(root, "public", "og-sektor.png"), makePngBytes(1200, 630, 9));
		// Oversized file (> 0.005 MB = ~5 KB)
		const bigPng = new Uint8Array(8_192);
		bigPng.set(makePngBytes(2000, 1000, 7), 0);
		writeFileSync(join(root, "public", "images", "huge.png"), bigPng);

		const seedDoc = {
			$schema: "https://emdashcms.com/seed.schema.json",
			version: "1",
			content: {
				pages: [
					{
						id: "home",
						slug: "home",
						status: "published",
						data: {
							title: "Home",
							sections: [
								{
									id: "hero_01",
									type: "hero",
									version: 2,
									props: {
										headline: "Media Test",
										image: { src: "/images/hero.png", alt: "Hero" },
										remote: "https://cdn.example.com/keep.png",
									},
									meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
								},
							],
						},
					},
				],
			},
		};
		writeFileSync(join(root, "seed", "seed.json"), JSON.stringify(seedDoc, null, 2));

		const dbPath = join(root, ".data", "sektor.db");
		const first = await runMediaIngest({
			root,
			dir: "public",
			db: dbPath,
			rewritePublic: true,
			maxMb: 0.005, // ~5 KB limit so huge.png is skipped
		});

		expect(first.ok, JSON.stringify(first)).toBe(true);
		expect(first.uploaded).toBe(2); // diagram.svg + hero.png (duplicate shares SHA-256)
		expect(first.deduplicated).toBe(1);
		expect(first.skipped.some((s) => s.reason === "exceeds_max_mb" && s.file.endsWith("huge.png"))).toBe(true);
		expect(first.skipped.some((s) => s.reason === "meta_file" && s.file.endsWith("favicon.svg"))).toBe(true);
		expect(first.skipped.some((s) => s.reason === "meta_file" && s.file.endsWith("og-sektor.png"))).toBe(true);

		const heroItem = first.items.find((i) => i.publicPath === "/images/hero.png");
		const svgItem = first.items.find((i) => i.publicPath === "/images/diagram.svg");
		expect(heroItem?.dimensions).toEqual({ width: 1280, height: 720, aspectRatio: "16:9" });
		expect(svgItem?.dimensions).toEqual({ width: 600, height: 400, aspectRatio: "3:2" });
		expect(first.rewrittenRefs).toHaveLength(1);
		expect(first.rewrittenRefs[0]?.from).toBe("/images/hero.png");
		expect(first.rewrittenRefs[0]?.to).toMatch(/^\/_emdash\/api\/media\/file\//);

		// Verify seed.json rewritten safely while leaving https:// untouched
		const updatedSeed = JSON.parse(readFileSync(join(root, "seed", "seed.json"), "utf8")) as {
			content: { pages: Array<{ data: { sections: Array<{ props: { image: { src: string }; remote: string } }> } }> };
		};
		expect(updatedSeed.content.pages[0]!.data.sections[0]!.props.image.src).toBe(heroItem?.url);
		expect(updatedSeed.content.pages[0]!.data.sections[0]!.props.remote).toBe("https://cdn.example.com/keep.png");

		// Verify sektor_media_index in SQLite
		const sqlite = openNodeSqlite(dbPath);
		try {
			const rows = sqlite.database.prepare(`SELECT media_id, url, width, height FROM sektor_media_index`).all() as Array<{
				media_id: string;
				url: string;
				width: number;
				height: number;
			}>;
			expect(rows).toHaveLength(2);
			expect(rows.some((r) => r.width === 1280 && r.height === 720)).toBe(true);
			expect(rows.some((r) => r.width === 600 && r.height === 400)).toBe(true);
		} finally {
			sqlite.close();
		}

		// Second run deduplicates everything cleanly
		const second = await runMediaIngest({ root, dir: "public", db: dbPath, maxMb: 0.005 });
		expect(second.ok).toBe(true);
		expect(second.uploaded).toBe(0);
		expect(second.deduplicated).toBe(3);
	});

	it("V4-T2 — sektor sync push|pull preserves EmDash seed structure, delegates .cms-brain tombstones, refreshes indexes, and blocks on two-way conflicts", async () => {
		const root = makeTempDir("sektor-v4-sync-");
		mkdirSync(join(root, "seed"), { recursive: true });
		mkdirSync(join(root, ".cms-brain"), { recursive: true });

		const initialSeed = {
			$schema: "https://emdashcms.com/seed.schema.json",
			version: "1",
			meta: { name: "Sync Fixture", description: "Test", author: "Sektor" },
			settings: { title: "Sync Site", tagline: "Zero drift" },
			collections: [{ slug: "pages", label: "Pages" }],
			menus: [{ slug: "main", items: [] }],
			content: {
				pages: [
					{
						id: "home",
						slug: "home",
						status: "published",
						data: {
							title: "Home v1",
							excerpt: "Original home",
							sections: [
								{
									id: "hero_01",
									type: "hero",
									version: 2,
									props: { headline: "Welcome {{facts.brand_name}}" },
									meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
								},
							],
						},
					},
				],
			},
		};
		writeFileSync(join(root, "seed", "seed.json"), JSON.stringify(initialSeed, null, 2));
		writeFileSync(join(root, ".cms-brain", "decisions.json"), "[]\n");
		writeFileSync(join(root, ".cms-brain", "playbooks.json"), "[]\n");
		writeFileSync(join(root, ".cms-brain", "blueprints.json"), "[]\n");
		writeFileSync(join(root, ".cms-brain", "facts.snapshot.json"), JSON.stringify({ brand_name: "Sektor" }, null, 2));
		writeFileSync(
			join(root, ".cms-brain", "tombstones.json"),
			JSON.stringify([{ kind: "playbook", key: "deleted-old-playbook", deletedAt: "2026-12-10T00:00:00.000Z" }], null, 2),
		);

		const dbPath = join(root, ".data", "sektor.db");

		// 1. Push local seed + brain -> SQLite
		const pushed = await runSync({ root, direction: "push", db: dbPath });
		expect(pushed.ok, JSON.stringify(pushed)).toBe(true);
		expect(pushed.summary.create).toBeGreaterThanOrEqual(1);
		expect(pushed.brain?.ok).toBe(true);

		// Verify sektor_slug_index & sektor_facts_refs were explicitly refreshed
		const sqlite = openNodeSqlite(dbPath);
		try {
			const slugRow = sqlite.database.prepare(`SELECT slug, title, status FROM sektor_slug_index WHERE slug = 'home'`).get() as {
				slug: string;
				title: string;
				status: string;
			};
			expect(slugRow).toEqual({ slug: "home", title: "Home v1", status: "published" });

			const factRefs = sqlite.database.prepare(`SELECT fact_key, slug FROM sektor_facts_refs WHERE slug = 'home'`).all() as Array<{
				fact_key: string;
				slug: string;
			}>;
			expect(factRefs.some((r) => r.fact_key === "brand_name")).toBe(true);

			// Verify brain tombstone was pushed to DB
			const tombs = sqlite.database.prepare(`SELECT entity_key FROM sektor_brain_tombstones`).all() as Array<{ entity_key: string }>;
			expect(tombs.some((t) => t.entity_key === "deleted-old-playbook")).toBe(true);

			// 2. Simulate remote D1 edit on `home`
			sqlite.database.prepare(`UPDATE ec_pages SET title = 'Home Edited In D1' WHERE slug = 'home'`).run();
		} finally {
			sqlite.close();
		}

		// 3. Pull D1 edits -> seed/seed.json (preserves top-level structure)
		const pulled = await runSync({ root, direction: "pull", db: dbPath });
		expect(pulled.ok, JSON.stringify(pulled)).toBe(true);
		expect(pulled.summary.update).toBe(1);
		const afterPull = JSON.parse(readFileSync(join(root, "seed", "seed.json"), "utf8")) as typeof initialSeed;
		expect(afterPull.$schema).toBe(initialSeed.$schema);
		expect(afterPull.collections).toEqual(initialSeed.collections);
		expect(afterPull.menus).toEqual(initialSeed.menus);
		expect(afterPull.content.pages[0]!.data.title).toBe("Home Edited In D1");

		// 4. Simulate concurrent two-way drift (both local seed.json AND SQLite mutate `home`)
		afterPull.content.pages[0]!.data.title = "Home Local Branch Edit";
		writeFileSync(join(root, "seed", "seed.json"), JSON.stringify(afterPull, null, 2));
		const sqlite2 = openNodeSqlite(dbPath);
		try {
			sqlite2.database.prepare(`UPDATE ec_pages SET title = 'Home Remote Admin Edit' WHERE slug = 'home'`).run();
		} finally {
			sqlite2.close();
		}

		// Without --force: MUST fail with SyncConflict[] and write nothing
		const conflictRun = await runSync({ root, direction: "push", db: dbPath });
		expect(conflictRun.ok).toBe(false);
		expect(conflictRun.conflicts).toHaveLength(1);
		expect(conflictRun.conflicts[0]).toMatchObject({ kind: "page", key: "home" });

		// Verify DB was NOT overwritten
		const sqlite3 = openNodeSqlite(dbPath);
		try {
			const row = sqlite3.database.prepare(`SELECT title FROM ec_pages WHERE slug = 'home'`).get() as { title: string };
			expect(row.title).toBe("Home Remote Admin Edit");
		} finally {
			sqlite3.close();
		}

		// With --force: succeeds and refreshes index
		const forcedPush = await runSync({ root, direction: "push", db: dbPath, force: true });
		expect(forcedPush.ok, JSON.stringify(forcedPush)).toBe(true);
		const sqlite4 = openNodeSqlite(dbPath);
		try {
			const row = sqlite4.database.prepare(`SELECT title FROM ec_pages WHERE slug = 'home'`).get() as { title: string };
			expect(row.title).toBe("Home Local Branch Edit");
			const slugRow = sqlite4.database.prepare(`SELECT title FROM sektor_slug_index WHERE slug = 'home'`).get() as { title: string };
			expect(slugRow.title).toBe("Home Local Branch Edit");
		} finally {
			sqlite4.close();
		}
	});

	it("V4-T3 — sektor doctor flags hardcoded static pages, unindexed public/ images, and EMDASH_SITE_URL mismatch while passing valid DB-backed routes", async () => {
		const root = createStarterFixture("sektor-v4-doctor-");

		// Add a valid DB-backed explicit route (should NOT trigger false positive)
		writeFileSync(
			join(root, "src", "pages", "dashboard.astro"),
			`---\nimport { loadPage } from "../lib/page";\nconst { page } = await loadPage("dashboard", Astro.url, Astro.locals);\n---\n<div>{page?.title}</div>\n`,
		);

		const clean = await runDoctor({ root });
		expect(clean.checks.find((c) => c.name === "no hardcoded static page bypasses")?.ok).toBe(true);
		expect(clean.checks.find((c) => c.name === "no unindexed public/ media")?.ok).toBe(true);
		expect(clean.checks.find((c) => c.name === "EMDASH_SITE_URL matches custom domain")?.ok).toBe(true);

		// 1. Add rogue hardcoded static .astro page (no DB loader)
		writeFileSync(
			join(root, "src", "pages", "rogue-landing.astro"),
			`<html><head><title>Rogue</title></head><body><h1>Hardcoded Bypass</h1></body></html>`,
		);
		// 2. Add unindexed public/rogue.png
		writeFileSync(join(root, "public", "rogue.png"), makePngBytes(400, 300, 3));
		// 3. Configure custom domain with mismatched workers.dev EMDASH_SITE_URL
		writeFileSync(
			join(root, "wrangler.jsonc"),
			JSON.stringify(
				{
					name: "rogue-site",
					routes: [{ pattern: "sektor.example.com", custom_domain: true }],
					vars: { EMDASH_SITE_URL: "https://rogue-site.workers.dev" },
					d1_databases: [{ binding: "DB", database_id: "00000000-0000-0000-0000-000000000000" }],
				},
				null,
				2,
			),
		);

		const failed = await runDoctor({ root, prod: true });
		expect(failed.ok).toBe(false);
		expect(failed.checks.find((c) => c.name === "no hardcoded static page bypasses")?.ok).toBe(false);
		expect(failed.checks.find((c) => c.name === "no unindexed public/ media")?.ok).toBe(false);
		expect(failed.checks.find((c) => c.name === "EMDASH_SITE_URL matches custom domain")?.ok).toBe(false);
		expect(failed.checks.find((c) => c.name === "EMDASH_ENCRYPTION_KEY configured")?.ok).toBe(false);

		// Deploy preflight offline check accurately flags placeholder bindings without needing CF login
		const preflight = await runDeployPreflight({ root, skipBuild: true });
		expect(preflight.ok).toBe(false);
		expect(preflight.mode).toBe("offline");
		expect(preflight.placeholders).toHaveLength(1);
		expect(preflight.commands).toEqual([
			"npx emdash secrets generate",
			"npx wrangler secret put EMDASH_ENCRYPTION_KEY",
			"npx wrangler deploy",
		]);
	});

	it("V4-T4 — sektor adopt rescues public/ images and extracts static .astro metadata non-destructively", async () => {
		const root = makeTempDir("sektor-v4-adopt-");
		mkdirSync(join(root, "public", "images"), { recursive: true });
		mkdirSync(join(root, "src", "pages"), { recursive: true });
		mkdirSync(join(root, "seed"), { recursive: true });

		writeFileSync(join(root, "public", "images", "legacy.png"), makePngBytes(800, 600, 5));
		const legacyAstroPath = join(root, "src", "pages", "legacy-about.astro");
		const legacyAstroSource = `---
const pageTitle = "About Legacy Corp";
---
<html>
  <head>
    <title>{pageTitle}</title>
    <meta name="description" content="Founded in 2020 to build cloud tools." />
  </head>
  <body>
    <h1>Building reliable infrastructure</h1>
    <p>We ship fast without breaking production.</p>
    <img src="/images/legacy.png" alt="Team photo" />
  </body>
</html>`;
		writeFileSync(legacyAstroPath, legacyAstroSource);
		writeFileSync(
			join(root, "seed", "seed.json"),
			JSON.stringify({
				version: "1",
				content: {
					pages: [
						{
							id: "home",
							slug: "home",
							status: "published",
							data: {
								title: "Home",
								sections: [
									{
										id: "hero_01",
										type: "hero",
										version: 2,
										props: { image: { src: "/images/legacy.png" } },
										meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
									},
								],
							},
						},
					],
				},
			}),
		);

		const dbPath = join(root, ".data", "sektor.db");

		// 1. --images-only rescues images without generating page proposals
		const imagesOnly = await runAdopt({ root, imagesOnly: true, db: dbPath });
		expect(imagesOnly.ok, JSON.stringify(imagesOnly)).toBe(true);
		expect(imagesOnly.media.uploaded).toBe(1);
		expect(imagesOnly.media.rewrittenRefs).toHaveLength(1);
		expect(imagesOnly.proposals).toHaveLength(0);
		expect(existsSync(join(root, ".sektor-adopt", "draft-pages.json"))).toBe(false);

		// 2. Full adopt extracts static .astro into .sektor-adopt/draft-pages.json WITHOUT mutating source .astro
		// AND rewrites newly ingested image URLs directly into the draft proposal sections (H8)
		const full = await runAdopt({ root, db: dbPath });
		expect(full.ok, JSON.stringify(full)).toBe(true);
		expect(full.proposals).toHaveLength(1);
		expect(full.proposals[0]?.slug).toBe("legacy-about");
		expect(full.proposals[0]?.headline).toBe("Building reliable infrastructure");
		expect(full.outputFile).toBe(".sektor-adopt/draft-pages.json");
		expect(existsSync(join(root, ".sektor-adopt", "draft-pages.json"))).toBe(true);
		// Proposal section image src is already rewritten to /_emdash/api/media/file/...
		const proposalProps = full.proposals[0]!.sections[0]!.props as { image?: { src?: string } };
		expect(proposalProps.image?.src).toMatch(/^\/_emdash\/api\/media\/file\//);
		// Source .astro file is byte-for-byte untouched
		expect(readFileSync(legacyAstroPath, "utf8")).toBe(legacyAstroSource);

		// 3. Adopt succeeds cleanly even when default public/ does NOT exist (H8)
		const noPubRoot = makeTempDir("sektor-v4-adopt-nopub-");
		mkdirSync(join(noPubRoot, "src", "pages"), { recursive: true });
		writeFileSync(join(noPubRoot, "src", "pages", "solo.astro"), `<html><body><h1>Solo Page</h1><p>No public dir.</p></body></html>`);
		const noPubRes = await runAdopt({ root: noPubRoot, db: join(noPubRoot, ".data", "sektor.db") });
		expect(noPubRes.ok, JSON.stringify(noPubRes)).toBe(true);
		expect(noPubRes.proposals).toHaveLength(1);
	});

	it("V4-R1 — regression checks: C2 remote {ok:false}, C3 .data/uploads + sha1 parity, C4 .gif + remote .svg skip, C5 soft-deleted ec_pages, H5 symlink escape, M1/M2/M5 doctor guards", async () => {
		// 1. C3 + C4 + H5: .gif supported, symlink escape rejected, files copied to .data/uploads, sha1:<hex> stored in media.content_hash
		const outsideDir = makeTempDir("sektor-v4-outside-");
		const secretImg = join(outsideDir, "secret.png");
		writeFileSync(secretImg, makePngBytes(100, 100, 4));

		const root = makeTempDir("sektor-v4-reg-");
		mkdirSync(join(root, "public", "images"), { recursive: true });
		const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0x00, 0x10, 0x00]); // 16x16 GIF89a
		writeFileSync(join(root, "public", "images", "anim.gif"), gifBytes);
		// Windows without Developer Mode cannot create file symlinks (EPERM); skip only the escape assertion there.
		let canSymlink = true;
		try {
			symlinkSync(secretImg, join(root, "public", "images", "escape.png"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
			canSymlink = false;
		}

		const dbPath = join(root, ".data", "sektor.db");
		const ingestRes = await runMediaIngest({ root, dir: "public", db: dbPath });
		expect(ingestRes.ok, JSON.stringify(ingestRes)).toBe(true);
		expect(ingestRes.uploaded).toBe(1);
		expect(ingestRes.items[0]?.publicPath).toBe("/images/anim.gif");
		expect(ingestRes.items[0]?.dimensions).toEqual({ width: 16, height: 16, aspectRatio: "1:1" });
		if (canSymlink) expect(ingestRes.skipped.some((s) => s.reason === "symlink_escape" && s.file.endsWith("escape.png"))).toBe(true);

		// Verify file stored in .data/uploads/ (EmDash localStorage dir) and media.content_hash uses EmDash `sha1:<hex>`
		const storageKey = ingestRes.items[0]!.url.split("/").pop()!;
		expect(existsSync(join(root, ".data", "uploads", storageKey))).toBe(true);
		const expectedSha1 = `sha1:${createHash("sha1").update(gifBytes).digest("hex")}`;
		const db = openNodeSqlite(dbPath);
		try {
			const mediaRow = db.database.prepare(`SELECT content_hash FROM media LIMIT 1`).get() as { content_hash: string };
			expect(mediaRow.content_hash).toBe(expectedSha1);

			// C5: soft-deleted ec_pages row (deleted_at IS NOT NULL) MUST NOT be pulled into seed.json
			db.database.exec(`
				CREATE TABLE ec_pages (
					id TEXT PRIMARY KEY,
					slug TEXT UNIQUE NOT NULL,
					status TEXT NOT NULL,
					title TEXT NOT NULL,
					sections TEXT NOT NULL,
					deleted_at TEXT,
					version INTEGER DEFAULT 1,
					created_at TEXT NOT NULL,
					updated_at TEXT NOT NULL
				);
				INSERT INTO ec_pages (id, slug, status, title, sections, deleted_at, created_at, updated_at)
				VALUES ('p1', 'alive', 'published', 'Alive Page', '[]', NULL, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
				INSERT INTO ec_pages (id, slug, status, title, sections, deleted_at, created_at, updated_at)
				VALUES ('p2', 'trashed', 'published', 'Trashed Page', '[]', '2026-12-02T00:00:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
			`);
		} finally {
			db.close();
		}

		const pullRes = await runSync({ root, direction: "pull", db: dbPath });
		expect(pullRes.ok, JSON.stringify(pullRes)).toBe(true);
		const pulledSeed = JSON.parse(readFileSync(join(root, "seed", "seed.json"), "utf8")) as {
			content: { pages: Array<{ slug: string }> };
		};
		expect(pulledSeed.content.pages.map((p) => p.slug)).toEqual(["alive"]);

		// 2. C2 + C4 remote HTTP checks against mock EmDash server
		const server = createServer((req, res) => {
			if (req.url === "/_emdash/api/plugins/sektor/sync_snapshot") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ success: true, data: { ok: true, snapshot: { pages: [], facts: {}, theme: null } } }));
				return;
			}
			if (req.url === "/_emdash/api/plugins/sektor/sync_apply") {
				// EmDash HTTP 200 envelope wrapping plugin `{ ok: false, code: "FORBIDDEN" }`
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ success: true, data: { ok: false, code: "FORBIDDEN", message: "Editor role required" } }));
				return;
			}
			if (req.url === "/_emdash/api/media") {
				// Simulate EmDash rejecting SVG with 400 INVALID_TYPE
				res.writeHead(400, { "content-type": "application/json" });
				res.end(JSON.stringify({ success: false, error: { code: "INVALID_TYPE", message: "File type not allowed" } }));
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
		const addr = server.address();
		const port = typeof addr === "object" && addr ? addr.port : 0;
		const baseUrl = `http://127.0.0.1:${port}`;
		try {
			// C2: sync_apply returning { ok: false } MUST fail runSync (not silently succeed!)
			const failedRemoteSync = await runSync({ root, direction: "push", url: baseUrl, token: "tok_test" });
			expect(failedRemoteSync.ok).toBe(false);
			expect(failedRemoteSync.errors.some((e) => e.includes("FORBIDDEN"))).toBe(true);

			// C4: remote media ingest gracefully skips SVG when EmDash returns 400 INVALID_TYPE
			const svgRoot = makeTempDir("sektor-v4-svg-remote-");
			mkdirSync(join(svgRoot, "public", "images"), { recursive: true });
			writeFileSync(join(svgRoot, "public", "images", "vec.svg"), `<svg viewBox="0 0 100 100"></svg>`);
			const remoteSvgRes = await runMediaIngest({ root: svgRoot, dir: "public", url: baseUrl, token: "tok_test" });
			expect(remoteSvgRes.ok, JSON.stringify(remoteSvgRes)).toBe(true);
			expect(remoteSvgRes.skipped.some((s) => s.reason === "unsupported_remote_mime")).toBe(true);
		} finally {
			await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
		}

		// 3. M1 + M2 + M5 doctor checks: malformed encryption key rejected, comment-bypass rejected, wildcard custom domain accepted
		const docRoot = createStarterFixture("sektor-v4-doc-reg-");
		writeFileSync(join(docRoot, ".dev.vars"), `EMDASH_ENCRYPTION_KEY= # todo not a real key\n`);
		writeFileSync(join(docRoot, "src", "pages", "spoofed.astro"), `<!-- loadPage("fake") -->\n<html><body><h1>Fake</h1></body></html>`);
		writeFileSync(
			join(docRoot, "wrangler.jsonc"),
			JSON.stringify(
				{
					name: "wild-site",
					routes: [{ pattern: "*.example.com/*" }],
					vars: { EMDASH_SITE_URL: "https://cms.example.com" },
				},
				null,
				2,
			),
		);
		const docBad = await runDoctor({ root: docRoot, prod: true });
		expect(docBad.checks.find((c) => c.name === "EMDASH_ENCRYPTION_KEY configured")?.ok).toBe(false);
		expect(docBad.checks.find((c) => c.name === "no hardcoded static page bypasses")?.ok).toBe(false);
		expect(docBad.checks.find((c) => c.name === "EMDASH_SITE_URL matches custom domain")?.ok).toBe(true);

		// Valid EmDash v1 key format (`emdash_enc_v1_<43 base64url chars>`) passes — including quoted + trailing `# comment` (R2-M2)
		const validKey = `emdash_enc_v1_${"A".repeat(43)}`;
		writeFileSync(join(docRoot, ".dev.vars"), `EMDASH_ENCRYPTION_KEY="${validKey}" # production key\n`);
		const docKeyOk = await runDoctor({ root: docRoot, prod: true });
		expect(docKeyOk.checks.find((c) => c.name === "EMDASH_ENCRYPTION_KEY configured")?.ok).toBe(true);
	});

	it("V4-R2 — Round 2 regressions: R2-H1 facts schema & no stray .cms-brain, R2-H2 revision rewrite/clear, R2-H3 publish warnings, R2-M1..M4", async () => {
		// 1. R2-M1: astro-paths supports `local({ directory })` and ignores commented-out config lines
		const cfgRoot = makeTempDir("sektor-v4-cfg-");
		writeFileSync(
			join(cfgRoot, "astro.config.mjs"),
			`// sqlite({ url: "file:./.data/commented-old.db" })\nimport emdash, { local, sqlite } from "emdash/astro";\nexport default {\n  integrations: [emdash({ database: sqlite({ url: "file:./.data/real.db" }), storage: local({ directory: "./.data/custom-uploads" }) })],\n};\n`,
		);
		expect(resolveDefaultSqlitePath(cfgRoot)).toBe(join(cfgRoot, ".data", "real.db"));
		expect(resolveLocalUploadsDir(cfgRoot)).toBe(join(cfgRoot, ".data", "custom-uploads"));

		// 2. R2-M3: static-pages rejects template-literal spoof AND survives "/*" / "*/" strings around real loadPage()
		const spRoot = makeTempDir("sektor-v4-sp-");
		mkdirSync(join(spRoot, "src", "pages"), { recursive: true });
		writeFileSync(
			join(spRoot, "src", "pages", "spoof-template.astro"),
			"---\nconst note = `loadPage(\"fake\")`;\n---\n<h1>Hardcoded</h1>\n",
		);
		writeFileSync(
			join(spRoot, "src", "pages", "real-with-glob.astro"),
			`---\nconst glob = "/*";\nconst { page } = await loadPage("real", Astro.url, Astro.locals);\nconst end = "*/";\n---\n<div>{page?.title}</div>\n`,
		);
		const scanned = scanAstroPages(spRoot);
		expect(scanned.find((p) => p.relPath === "src/pages/spoof-template.astro")?.kind).toBe("hardcoded");
		expect(scanned.find((p) => p.relPath === "src/pages/real-with-glob.astro")?.kind).toBe("db-backed");

		// 3. R2-M4: runMediaIngest on a regular file returns structured error (no uncaught ENOTDIR)
		const fileRoot = makeTempDir("sektor-v4-notdir-");
		const singleFile = join(fileRoot, "single.png");
		writeFileSync(singleFile, makePngBytes(10, 10));
		const notDirRes = await runMediaIngest({ root: fileRoot, dir: "single.png", db: join(fileRoot, ".data", "sektor.db") });
		expect(notDirRes.ok).toBe(false);
		expect(notDirRes.errors.some((e) => e.includes("Not a directory") || e.includes("not a directory"))).toBe(true);

		// 4. R2-H1: Pull without `.cms-brain/` MUST NOT create `.cms-brain/`
		const noBrainRoot = makeTempDir("sektor-v4-nobrain-");
		const noBrainDb = join(noBrainRoot, ".data", "sektor.db");
		mkdirSync(join(noBrainRoot, ".data"), { recursive: true });
		const db1 = openNodeSqlite(noBrainDb);
		try {
			db1.database.exec(`
				CREATE TABLE sektor_facts (fact_key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);
				INSERT INTO sektor_facts VALUES ('brand_name', '"Sektor"', '2026-12-01T00:00:00.000Z', 'seed');
			`);
		} finally {
			db1.close();
		}
		const noBrainPull = await runSync({ root: noBrainRoot, direction: "pull", db: noBrainDb });
		expect(noBrainPull.ok, JSON.stringify(noBrainPull)).toBe(true);
		expect(existsSync(join(noBrainRoot, ".cms-brain"))).toBe(false);

		// 5. R2-H1: Invalid fact in `.cms-brain/facts.snapshot.json` against `src/facts.schema.ts` blocks sync push BEFORE writing pages
		const factRoot = createStarterFixture("sektor-v4-factschema-");
		writeFileSync(
			join(factRoot, "src", "facts.schema.ts"),
			`export const facts = {\n  validateFact(key: string, value: unknown) {\n    if (key === "pro_price_monthly" && typeof value !== "number") return { ok: false, message: "expected number" };\n    return { ok: true };\n  },\n};\n`,
		);
		const factDb = join(factRoot, ".data", "sektor.db");
		const badFacts = JSON.parse(readFileSync(join(factRoot, ".cms-brain", "facts.snapshot.json"), "utf8")) as Record<string, unknown>;
		badFacts.pro_price_monthly = "free-invalid-string"; // schema requires number
		writeFileSync(join(factRoot, ".cms-brain", "facts.snapshot.json"), JSON.stringify(badFacts, null, 2));
		const badFactPush = await runSync({ root: factRoot, direction: "push", db: factDb });
		expect(badFactPush.ok).toBe(false);
		expect(badFactPush.errors.some((e) => e.includes("pro_price_monthly")), JSON.stringify(badFactPush.errors)).toBe(true);
		// DB must NOT have ec_pages created because validation failed BEFORE any writes
		expect(existsSync(factDb)).toBe(false);

		// 6. R2-H2: Local sync push clears live_revision_id AND media ingest --rewrite-public rewrites revisions rows
		const revRoot = makeTempDir("sektor-v4-rev-");
		mkdirSync(join(revRoot, "public", "images"), { recursive: true });
		mkdirSync(join(revRoot, "seed"), { recursive: true });
		mkdirSync(join(revRoot, ".data"), { recursive: true });
		writeFileSync(join(revRoot, "public", "images", "banner.png"), makePngBytes(640, 360, 2));
		const revDb = join(revRoot, ".data", "sektor.db");
		const initialSections = [
			{
				id: "hero_rev01",
				type: "hero",
				version: 2,
				props: { headline: "Old", image: { src: "/images/banner.png", alt: "Banner" } },
				meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
			},
		];
		const db2 = openNodeSqlite(revDb);
		try {
			db2.database.exec(`
				CREATE TABLE ec_pages (
					id TEXT PRIMARY KEY,
					slug TEXT UNIQUE NOT NULL,
					status TEXT NOT NULL,
					title TEXT NOT NULL,
					sections TEXT NOT NULL,
					live_revision_id TEXT,
					draft_revision_id TEXT,
					created_at TEXT NOT NULL,
					updated_at TEXT NOT NULL
				);
				CREATE TABLE revisions (id TEXT PRIMARY KEY, data TEXT NOT NULL);
			`);
			db2.database
				.prepare(`INSERT INTO revisions (id, data) VALUES (?, ?)`)
				.run("rev_live_1", JSON.stringify({ title: "Old", sections: initialSections }));
			db2.database
				.prepare(`INSERT INTO ec_pages VALUES ('p_home', 'home', 'published', 'Old', ?, 'rev_live_1', NULL, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`)
				.run(JSON.stringify(initialSections));
		} finally {
			db2.close();
		}
		// Media ingest --rewrite-public rewrites BOTH ec_pages AND revisions.data!
		const revIngest = await runMediaIngest({ root: revRoot, dir: "public", db: revDb, rewritePublic: true });
		expect(revIngest.ok, JSON.stringify(revIngest)).toBe(true);
		const db3 = openNodeSqlite(revDb);
		try {
			const revRow = db3.database.prepare(`SELECT data FROM revisions WHERE id = 'rev_live_1'`).get() as { data: string };
			expect(revRow.data).toContain("/_emdash/api/media/file/");
			expect(revRow.data).not.toContain("/images/banner.png");
		} finally {
			db3.close();
		}
		// Sync push updates ec_pages and clears live_revision_id so liveData() never reads stale revisions
		writeFileSync(
			join(revRoot, "seed", "seed.json"),
			JSON.stringify({
				version: "1",
				content: { pages: [{ id: "p_home", slug: "home", status: "published", data: { title: "New Pushed", sections: [] } }] },
			}),
		);
		const revPush = await runSync({ root: revRoot, direction: "push", db: revDb, force: true });
		expect(revPush.ok, JSON.stringify(revPush)).toBe(true);
		const db4 = openNodeSqlite(revDb);
		try {
			const pageRow = db4.database.prepare(`SELECT title, live_revision_id FROM ec_pages WHERE slug = 'home'`).get() as {
				title: string;
				live_revision_id: string | null;
			};
			expect(pageRow.title).toBe("New Pushed");
			expect(pageRow.live_revision_id).toBeNull();
		} finally {
			db4.close();
		}

		// 7. R2-H3: Remote publishBlockedSlugs surfaces warnings and prevents sync-state from recording blocked slug as published
		const warnServer = createServer((req, res) => {
			if (req.url === "/_emdash/api/plugins/sektor/sync_snapshot") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ success: true, data: { ok: true, snapshot: { pages: [], facts: {}, theme: null } } }));
				return;
			}
			if (req.url === "/_emdash/api/plugins/sektor/sync_apply") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						success: true,
						data: {
							ok: true,
							pagesCreated: 1,
							pagesUpdated: 0,
							pagesPublished: 0,
							factsUpdated: 0,
							themeUpdated: false,
							publishBlockedSlugs: ["home"],
							warnings: ['Page "home" saved as draft (publish blocked: Policy gate failed)'],
						},
					}),
				);
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise<void>((r) => warnServer.listen(0, "127.0.0.1", () => r()));
		const warnPort = (warnServer.address() as { port: number }).port;
		try {
			const warnRoot = makeTempDir("sektor-v4-warn-");
			mkdirSync(join(warnRoot, "seed"), { recursive: true });
			writeFileSync(
				join(warnRoot, "seed", "seed.json"),
				JSON.stringify({
					version: "1",
					content: { pages: [{ id: "home", slug: "home", status: "published", data: { title: "Home", sections: [] } }] },
				}),
			);
			const warnRes = await runSync({ root: warnRoot, direction: "push", url: `http://127.0.0.1:${warnPort}`, token: "tok" });
			expect(warnRes.ok, JSON.stringify(warnRes)).toBe(true);
			expect(warnRes.warnings).toHaveLength(1);
			expect(warnRes.warnings[0]).toContain("publish blocked");
			const state = JSON.parse(readFileSync(join(warnRoot, ".sektor", "sync-state.json"), "utf8")) as { pages: Record<string, string> };
			expect(state.pages.home).toBeUndefined();
		} finally {
			await new Promise<void>((r) => warnServer.close(() => r()));
		}
	});
});
