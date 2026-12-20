import { describe, expect, it } from "vitest";

import {
	SectionSchema,
	computeAssetHash,
	computeSyncPlan,
	detectMediaIdRefs,
	detectStaticPublicImageRefs,
	extractStaticAstroPage,
	hashSyncFact,
	hashSyncPage,
	hashSyncTheme,
	parseImageDimensions,
	rewriteMediaPathsInSections,
	type Section,
	type SyncPageRecord,
} from "../src/index.js";

function makePng(width: number, height: number): Uint8Array {
	const buf = new Uint8Array(24);
	// PNG signature
	buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
	// IHDR chunk length (13) + "IHDR"
	buf.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
	const view = new DataView(buf.buffer);
	view.setUint32(16, width, false);
	view.setUint32(20, height, false);
	return buf;
}

function makeJpeg(width: number, height: number, sofMarker = 0xc0): Uint8Array {
	const buf = new Uint8Array([
		0xff, 0xd8, // SOI
		0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0 dummy
		0xff, sofMarker, 0x00, 0x0b, // SOF segment length 11
		0x08, // precision
		(height >> 8) & 0xff, height & 0xff,
		(width >> 8) & 0xff, width & 0xff,
		0x03, 0x01, 0x11, 0x00,
		0xff, 0xd9, // EOI
	]);
	return buf;
}

function makeGif(width: number, height: number): Uint8Array {
	const buf = new Uint8Array(10);
	buf.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // GIF89a
	const view = new DataView(buf.buffer);
	view.setUint16(6, width, true);
	view.setUint16(8, height, true);
	return buf;
}

function makeWebpVp8X(width: number, height: number): Uint8Array {
	const buf = new Uint8Array(30);
	const enc = new TextEncoder();
	buf.set(enc.encode("RIFF"), 0);
	buf.set(enc.encode("WEBP"), 8);
	buf.set(enc.encode("VP8X"), 12);
	const wMinus1 = width - 1;
	const hMinus1 = height - 1;
	buf[24] = wMinus1 & 0xff;
	buf[25] = (wMinus1 >> 8) & 0xff;
	buf[26] = (wMinus1 >> 16) & 0xff;
	buf[27] = hMinus1 & 0xff;
	buf[28] = (hMinus1 >> 8) & 0xff;
	buf[29] = (hMinus1 >> 16) & 0xff;
	return buf;
}

function makeWebpVp8L(width: number, height: number): Uint8Array {
	const buf = new Uint8Array(25);
	const enc = new TextEncoder();
	buf.set(enc.encode("RIFF"), 0);
	buf.set(enc.encode("WEBP"), 8);
	buf.set(enc.encode("VP8L"), 12);
	buf[20] = 0x2f;
	const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
	new DataView(buf.buffer).setUint32(21, packed, true);
	return buf;
}

const sampleSection = (overrides: Partial<Section> = {}): Section => ({
	id: "hero_01",
	type: "hero",
	version: 2,
	props: {
		headline: "Hello",
		image: { src: "/images/hero.png", alt: "Hero", mediaId: "" },
		gallery: [
			{ url: "/assets/diagram.svg?v=2" },
			{ url: "https://cdn.example.com/images/remote.png" },
			{ url: "http://example.com/assets/legacy.jpg" },
			{ url: "data:image/png;base64,iVBORw0KGgo=" },
		],
	},
	meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
	...overrides,
});

describe("Pass 4 core contracts", () => {
	it("computes deterministic SHA-256 hashes even on sliced Uint8Array views", async () => {
		const backing = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
		const slice = backing.subarray(2, 6);
		const standalone = new Uint8Array([2, 3, 4, 5]);
		const hashA = await computeAssetHash(slice);
		const hashB = await computeAssetHash(standalone);
		expect(hashA).toBe(hashB);
		expect(hashA).toMatch(/^[0-9a-f]{64}$/);
	});

	it("parses PNG, JPEG, GIF, WebP (VP8X/VP8L), and SVG dimensions without native deps", () => {
		expect(parseImageDimensions(makePng(1920, 1080), ".png")).toEqual({ width: 1920, height: 1080, aspectRatio: "16:9" });
		expect(parseImageDimensions(makeJpeg(1200, 800, 0xc2), "jpg")).toEqual({ width: 1200, height: 800, aspectRatio: "3:2" });
		expect(parseImageDimensions(makeGif(640, 480), "gif")).toEqual({ width: 640, height: 480, aspectRatio: "4:3" });
		expect(parseImageDimensions(makeWebpVp8X(1600, 900), "webp")).toEqual({ width: 1600, height: 900, aspectRatio: "16:9" });
		expect(parseImageDimensions(makeWebpVp8L(800, 800), "webp")).toEqual({ width: 800, height: 800, aspectRatio: "1:1" });

		const svgViewBox = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630"><rect /></svg>`);
		expect(parseImageDimensions(svgViewBox, "svg")).toEqual({ width: 1200, height: 630, aspectRatio: "40:21" });

		const svgDims = new TextEncoder().encode(`<svg width="400px" height="300px" viewBox="0 0 100 100"></svg>`);
		expect(parseImageDimensions(svgDims, ".svg")).toEqual({ width: 400, height: 300, aspectRatio: "4:3" });

		// H6: stroke-width must NOT match width; single-axis width scales proportionally with viewBox
		const svgStroke = new TextEncoder().encode(`<svg stroke-width="2" viewBox="0 0 1200 630"></svg>`);
		expect(parseImageDimensions(svgStroke, "svg")).toEqual({ width: 1200, height: 630, aspectRatio: "40:21" });
		const svgProportional = new TextEncoder().encode(`<svg width="600" viewBox="0 0 1200 600"></svg>`);
		expect(parseImageDimensions(svgProportional, "svg")).toEqual({ width: 600, height: 300, aspectRatio: "2:1" });

		// H7: AVIF requires AVIF/MIAF ftyp brand and picks largest ispe over thumbnail
		const makeIspe = (w: number, h: number): Uint8Array => {
			const box = new Uint8Array(20);
			const dv = new DataView(box.buffer);
			dv.setUint32(0, 20, false);
			box.set(new TextEncoder().encode("ispe"), 4);
			dv.setUint32(12, w, false);
			dv.setUint32(16, h, false);
			return box;
		};
		const makeFtyp = (brand: string): Uint8Array => {
			const box = new Uint8Array(20);
			new DataView(box.buffer).setUint32(0, 20, false);
			box.set(new TextEncoder().encode(`ftyp${brand}`), 4);
			box.set(new TextEncoder().encode(brand), 16);
			return box;
		};
		const avifBuf = new Uint8Array(60);
		avifBuf.set(makeFtyp("avif"), 0);
		avifBuf.set(makeIspe(160, 90), 20); // thumbnail first
		avifBuf.set(makeIspe(1920, 1080), 40); // primary image second
		expect(parseImageDimensions(avifBuf, "avif")).toEqual({ width: 1920, height: 1080, aspectRatio: "16:9" });

		const mp4Buf = new Uint8Array(40);
		mp4Buf.set(makeFtyp("mp42"), 0);
		mp4Buf.set(makeIspe(1920, 1080), 20);
		expect(parseImageDimensions(mp4Buf, "avif")).toBeNull();

		// L1: malformed JPEG SOF segment with segmentLength < 7 returns null
		const badJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x03, 0x08, 0xff, 0xd9]);
		expect(parseImageDimensions(badJpeg, "jpg")).toBeNull();

		expect(parseImageDimensions(new Uint8Array([1, 2, 3]), "png")).toBeNull();
	});

	it("handles top-level mapped paths, ignores non-image /assets/*.pdf, preserves outer mediaId, and strips query on EmDash URLs", () => {
		const sec: Section = {
			id: "hero_edge",
			type: "hero",
			version: 2,
			props: {
				banner: "/hero.png",
				pdf: "/assets/whitepaper.pdf",
				mediaId: "med_outer_keep",
				image: { src: "/images/nested.png", mediaId: "" },
				emdashWithQuery: "/_emdash/api/media/file/01ABC.png?w=800",
			},
			meta: { source: "human", updatedAt: "2026-12-01T00:00:00.000Z" },
		};
		// PDF under /assets/ is not flagged as static image
		expect(detectStaticPublicImageRefs([sec])).toHaveLength(1);
		expect(detectStaticPublicImageRefs([sec])[0]?.path).toBe("/images/nested.png");

		const res = rewriteMediaPathsInSections([sec], {
			"/hero.png": { id: "med_banner", url: "/_emdash/api/media/file/01BANNER.png" },
			"/images/nested.png": { id: "med_nested", url: "/_emdash/api/media/file/01NESTED.png" },
		});
		const props = res.sections[0]!.props as { banner: string; mediaId: string; image: { src: string; mediaId: string } };
		expect(props.banner).toBe("/_emdash/api/media/file/01BANNER.png");
		expect(props.image.src).toBe("/_emdash/api/media/file/01NESTED.png");
		expect(props.image.mediaId).toBe("med_nested");
		// Outer mediaId MUST NOT be clobbered by nested image rewrite
		expect(props.mediaId).toBe("med_outer_keep");

		// EmDash URL query string stripped in detectMediaIdRefs
		const mediaRefs = detectMediaIdRefs([sec]);
		expect(mediaRefs.some((r) => r.url === "/_emdash/api/media/file/01ABC.png")).toBe(true);
	});

	it("handles empty frontmatter, data-src attributes, HTML comments, scripts, and unresolved expressions in extractStaticAstroPage", () => {
		const edgeAstro = `---
---
<!-- <h1>Commented Old Heading</h1> -->
<script>const html = "<p>Script fake</p>";</script>
<main>
  <h1>{unresolvedVar}</h1>
  <p>Real lead copy.</p>
  <img data-src="/fake.png" src="/images/actual.png" alt="Actual" />
</main>`;
		const proposal = extractStaticAstroPage(edgeAstro, "src/pages/edge.astro");
		expect(proposal.headline).toBe("edge");
		expect(proposal.leadParagraph).toBe("Real lead copy.");
		expect(proposal.images).toEqual([{ src: "/images/actual.png", alt: "Actual", isLocal: true }]);
		expect(proposal.warnings.some((w) => w.includes("<script>"))).toBe(true);
	});

	it("rewrites only local /images/* and /assets/* paths immutably while preserving external and data URIs", () => {
		const original = [sampleSection()];
		const snapshot = JSON.stringify(original);

		const result = rewriteMediaPathsInSections(original, {
			"/images/hero.png": { id: "med_01", url: "/_emdash/api/media/file/01HERO.png" },
			"/assets/diagram.svg": "/_emdash/api/media/file/01DIAG.svg",
		});

		// Input is strictly unmutated
		expect(JSON.stringify(original)).toBe(snapshot);
		expect(result.rewrittenRefs).toHaveLength(2);
		expect(result.rewrittenRefs[0]).toMatchObject({
			sectionId: "hero_01",
			propPath: "/image/src",
			from: "/images/hero.png",
			to: "/_emdash/api/media/file/01HERO.png",
			mediaId: "med_01",
		});

		const updatedProps = result.sections[0]!.props as {
			image: { src: string; mediaId: string };
			gallery: Array<{ url: string }>;
		};
		expect(updatedProps.image.src).toBe("/_emdash/api/media/file/01HERO.png");
		expect(updatedProps.image.mediaId).toBe("med_01");
		expect(updatedProps.gallery[0]!.url).toBe("/_emdash/api/media/file/01DIAG.svg");
		expect(updatedProps.gallery[1]!.url).toBe("https://cdn.example.com/images/remote.png");
		expect(updatedProps.gallery[2]!.url).toBe("http://example.com/assets/legacy.jpg");
		expect(updatedProps.gallery[3]!.url).toBe("data:image/png;base64,iVBORw0KGgo=");

		expect(detectStaticPublicImageRefs(original)).toHaveLength(2);
		expect(detectStaticPublicImageRefs(result.sections)).toHaveLength(0);
		expect(detectMediaIdRefs(result.sections).length).toBeGreaterThanOrEqual(2);
	});

	it("plans deterministic sync actions and detects two-way conflicts without silent overwrites", () => {
		const basePage: SyncPageRecord = {
			slug: "home",
			status: "published",
			title: "Home Base",
			sections: [sampleSection()],
		};
		const localEdited: SyncPageRecord = { ...basePage, title: "Home Local Edit" };
		const remoteEdited: SyncPageRecord = { ...basePage, title: "Home Remote Edit" };
		const newLocalPage: SyncPageRecord = { slug: "pricing", status: "draft", title: "Pricing", sections: [] };

		const base = {
			pages: { home: hashSyncPage(basePage) },
			facts: { price: hashSyncFact(19) },
			theme: hashSyncTheme({ presetId: "architectural-vellum", tokens: {} }),
		};

		// Clean 3-way push (only local changed + new page)
		const pushClean = computeSyncPlan({
			localPages: [localEdited, newLocalPage],
			remotePages: [basePage],
			localFacts: { price: 29 },
			remoteFacts: { price: 19 },
			localTheme: { presetId: "architectural-vellum", tokens: {} },
			remoteTheme: { presetId: "architectural-vellum", tokens: {} },
			direction: "push",
			base,
		});
		expect(pushClean.conflicts).toHaveLength(0);
		expect(pushClean.actions.find((a) => a.kind === "page" && a.key === "home")?.op).toBe("update");
		expect(pushClean.actions.find((a) => a.kind === "page" && a.key === "pricing")?.op).toBe("create");
		expect(pushClean.actions.find((a) => a.kind === "fact" && a.key === "price")?.op).toBe("update");

		// Two-way conflict when BOTH sides mutated differently
		const conflicted = computeSyncPlan({
			localPages: [localEdited],
			remotePages: [remoteEdited],
			localFacts: { price: 29 },
			remoteFacts: { price: 39 },
			localTheme: { presetId: "drafting-mono", tokens: { "--color-accent": "#000" } },
			remoteTheme: { presetId: "cobalt-blueprint", tokens: { "--color-accent": "#111" } },
			direction: "push",
			base,
		});
		expect(conflicted.conflicts).toHaveLength(3);
		expect(conflicted.conflicts.map((c) => `${c.kind}:${c.key}`)).toEqual(["page:home", "fact:price", "theme:active"]);

		// Explicit force overrides conflicts in requested direction
		const forced = computeSyncPlan({
			localPages: [localEdited],
			remotePages: [remoteEdited],
			localFacts: { price: 29 },
			remoteFacts: { price: 39 },
			localTheme: { presetId: "drafting-mono", tokens: { "--color-accent": "#000" } },
			remoteTheme: { presetId: "cobalt-blueprint", tokens: { "--color-accent": "#111" } },
			direction: "pull",
			base,
			force: true,
		});
		expect(forced.conflicts).toHaveLength(0);
		expect(forced.summary.update).toBe(3);
		expect(forced.actions.every((a) => a.target === "local")).toBe(true);
	});

	it("extracts conservative draft Section[] proposals from static .astro pages", () => {
		const astroSource = `---
const pageTitle = "Legacy Launch — Acme";
const desc = "Legacy marketing page built before Sektor.";
---
<html>
  <head>
    <title>{pageTitle}</title>
    <meta content={desc} name="description" />
  </head>
  <body>
    <main>
      <h1>Ship faster with <span>confidence</span></h1>
      <p>Zero drift between Git and your live headless CMS.</p>
      <img src="/images/launch-hero.png" alt="Launch Hero" />
      <img src="https://cdn.example.com/logo.svg" alt="Remote Logo" />
    </main>
  </body>
</html>`;

		const proposal = extractStaticAstroPage(astroSource, "src/pages/company/launch.astro");
		expect(proposal.slug).toBe("company-launch");
		expect(proposal.status).toBe("draft");
		expect(proposal.title).toBe("Legacy Launch — Acme");
		expect(proposal.description).toBe("Legacy marketing page built before Sektor.");
		expect(proposal.headline).toBe("Ship faster with confidence");
		expect(proposal.leadParagraph).toBe("Zero drift between Git and your live headless CMS.");
		expect(proposal.images).toHaveLength(2);
		expect(proposal.images[0]).toEqual({ src: "/images/launch-hero.png", alt: "Launch Hero", isLocal: true });
		expect(proposal.images[1]).toEqual({ src: "https://cdn.example.com/logo.svg", alt: "Remote Logo", isLocal: false });
		expect(proposal.sections).toHaveLength(1);
		expect(SectionSchema.safeParse(proposal.sections[0]).success).toBe(true);
		expect(proposal.warnings.some((w) => w.includes("sektor media ingest"))).toBe(true);
	});
});
