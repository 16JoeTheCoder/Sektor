/** Builds every seed row in memory. Sample telemetry and sample snapshots are always flagged `sample = 1`. */
import {
  applyPatch, BUILT_IN_MODULES, collectFactRefs, countWords, DEFAULT_SENTINEL, DEFAULT_THEME, diffPage, diffPost, diffTheme,
  estimateTokens, evaluatePage, evaluatePost, getPointer, MCP_TOOLS,
  type BlogInput, type FieldChange, type JsonPatchOp, type ModuleGroup, type SiteSchemaManifest,
} from "@sektor/core";
import { base64Url, randomBytes } from "./random";
import { SEED_POSTS } from "./seed-posts";

const DAY = 86_400_000;
export const SAMPLE_PREFIX = "sample:";

const MODULES: Record<(typeof BUILT_IN_MODULES)[number], { label: string; icon: string; group: ModuleGroup }> = {
  dashboard: { label: "Dashboard", icon: "LayoutDashboard", group: "workspace" },
  pages: { label: "Pages", icon: "PanelsTopLeft", group: "content" },
  media: { label: "Media", icon: "Image", group: "content" },
  blog: { label: "Blog", icon: "Newspaper", group: "content" },
  settings: { label: "Settings", icon: "Settings", group: "system" },
  agents: { label: "Agents", icon: "Bot", group: "system" },
};

/** Small deterministic generator, so the sample series looks the same on every new site. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function telemetry(today: number) {
  const random = sequence(20_26);
  const paths = [["/", 70], ["/pricing", 34], ["/about", 18], ["/blog", 26]] as const;
  const tools: Record<(typeof MCP_TOOLS)[number], number> = { site_brief: 5, cms_read: 11, cms_patch: 6, cms_verify: 5, cms_memory: 2 };
  const rows: { day: string; kind: string; key: string; count: number; samples: number[]; tokens: number }[] = [];
  for (let ago = 13; ago >= 0; ago--) {
    const date = new Date(today - ago * DAY);
    const weekend = [0, 6].includes(date.getUTCDay()) ? 0.6 : 1;
    const growth = 0.8 + ((13 - ago) / 13) * 0.45;
    const day = date.toISOString().slice(0, 10);
    const amount = (base: number) => Math.max(1, Math.round(base * weekend * growth * (0.75 + random() * 0.5)));
    for (const [path, base] of paths) {
      const samples = Array.from({ length: 12 }, () => Math.round(24 + random() * 38 + (random() > 0.9 ? 70 * random() : 0)));
      rows.push({ day, kind: "pageview", key: SAMPLE_PREFIX + path, count: amount(base), samples, tokens: 0 });
    }
    for (const tool of MCP_TOOLS) {
      const count = amount(tools[tool]);
      const samples = Array.from({ length: 6 }, () => Math.round(12 + random() * 30));
      rows.push({ day, kind: "mcp", key: SAMPLE_PREFIX + tool, count, samples, tokens: tool === "cms_patch" ? count * Math.round(900 + random() * 500) : 0 });
    }
  }
  return rows;
}

interface SampleEdit { target: string; path: string; before: string; label: string; daysAgo: number }

/** Each entry is an edit that could have led to today's text. The "after" value is read from the live document. */
const EDITS: SampleEdit[] = [
  { target: "page:home", path: "/sections/0/props/secondaryCta/label", before: "View pricing", label: "Clearer pricing button", daysAgo: 12 },
  { target: "page:home", path: "/sections/1/props/title", before: "Sektor in numbers", label: "Plainer metrics title", daysAgo: 10 },
  { target: "page:pricing", path: "/sections/1/props/intro", before: "Both plans run the same code.", label: "Say that modules are included", daysAgo: 9 },
  { target: "page:about", path: "/sections/1/props/title", before: "Our principles", label: "Plainer principles title", daysAgo: 7 },
  { target: "theme", path: "/muted", before: "#AEBBD0", label: "Lighter muted text", daysAgo: 5 },
  { target: "page:home", path: "/sections/6/props/headline", before: "Set it up in minutes", label: "Name the number of commands", daysAgo: 4 },
  { target: "blog:why-one-worker", path: "/excerpt", before: "The API, the admin, the media library and the public pages share one deployment.", label: "Fuller excerpt", daysAgo: 3 },
  { target: "page:home", path: "/sections/5/props/title", before: "Everything a site needs", label: "Say it is in one place", daysAgo: 1 },
];

export function buildSeed(manifest: SiteSchemaManifest, at: Date) {
  const stamp = (daysAgo: number, hour = 0) => new Date(at.getTime() - daysAgo * DAY - hour * 3_600_000).toISOString();
  const nowIso = at.toISOString();
  const facts = Object.fromEntries(manifest.facts.map((fact) => [fact.key, fact.value]));
  const knownPaths = ["/", "/blog", ...manifest.pages.map((page) => (page.slug === "home" ? "/" : `/${page.slug}`)), ...SEED_POSTS.map((post) => `/blog/${post.slug}`)];

  const pages = manifest.pages.map((page, i) => ({
    slug: page.slug, title: page.title, seo: JSON.stringify(page.seo), sections: JSON.stringify(page.sections), sort: i, at: stamp(13 - Math.min(i, 12)),
    score: evaluatePage({ title: page.title, seo: page.seo, sections: page.sections, schemas: manifest.sections, facts, theme: DEFAULT_THEME, knownPaths }).score,
  }));
  const posts = SEED_POSTS.map(({ daysAgo, ...post }) => {
    const input: BlogInput = { ...post, cover: null, author: manifest.site.name };
    return { input, daysAgo, score: evaluatePost(input).score, minutes: Math.max(1, Math.round(countWords(post.body) / 220)) };
  });

  const documents = new Map<string, { doc: unknown; rev: number; score: number | null; diff: (before: unknown, after: unknown) => FieldChange[] }>();
  for (const page of manifest.pages) {
    const doc = { title: page.title, seo: page.seo, sections: page.sections };
    const score = pages.find((row) => row.slug === page.slug)?.score ?? null;
    documents.set(`page:${page.slug}`, { doc, rev: 1, score, diff: (a, b) => diffPage(a as typeof doc, b as typeof doc, manifest.sections) });
  }
  for (const { input, score } of posts) documents.set(`blog:${input.slug}`, { doc: input, rev: 1, score, diff: (a, b) => diffPost(a as BlogInput, b as BlogInput) });
  documents.set("theme", { doc: DEFAULT_THEME, rev: 1, score: null, diff: (a, b) => diffTheme(a as typeof DEFAULT_THEME, b as typeof DEFAULT_THEME) });

  const snapshots = EDITS.flatMap((edit, i) => {
    const entry = documents.get(edit.target);
    if (!entry) return [];
    const value = getPointer(entry.doc, edit.path);
    if (value === undefined) return [];
    try {
      const earlier = applyPatch(entry.doc, [{ op: "replace", path: edit.path, value: edit.before }]).doc;
      const ops: JsonPatchOp[] = [{ op: "replace", path: edit.path, value }];
      const { reverseOps } = applyPatch(earlier, ops);
      return [{
        id: `snap_sample${i + 1}`, target: edit.target, label: edit.label, author: "Sample agent", ops: JSON.stringify(ops), reverse: JSON.stringify(reverseOps),
        changes: JSON.stringify(entry.diff(earlier, entry.doc)), rev: entry.rev, score: entry.score,
        tokens: Math.max(0, estimateTokens(JSON.stringify(entry.doc)) - estimateTokens(JSON.stringify(ops))), at: stamp(edit.daysAgo, i + 1),
      }];
    } catch {
      return [];
    }
  });

  return {
    modules: BUILT_IN_MODULES.map((slug, i) => ({ slug, id: `mod_${slug}`, ...MODULES[slug], sort: i * 10, at: nowIso })),
    pages,
    posts: posts.map(({ input, daysAgo, score, minutes }) => ({
      slug: input.slug, title: input.title, excerpt: input.excerpt, body: input.body, tags: JSON.stringify(input.tags), author: input.author,
      seo: JSON.stringify(input.seo), score, minutes, at: stamp(daysAgo),
    })),
    facts: manifest.facts.map((fact) => ({ key: fact.key, label: fact.label, type: fact.type, value: JSON.stringify(fact.value), at: nowIso })),
    refs: manifest.pages.flatMap((page) => [...new Set(collectFactRefs(page.sections, manifest.sections, page.seo).map((use) => use.key))].map((key) => ({ key, slug: page.slug }))),
    snapshots,
    telemetry: telemetry(at.getTime()).map((row) => ({ ...row, samples: JSON.stringify(row.samples) })),
    theme: JSON.stringify(DEFAULT_THEME),
    meta: [
      { key: "content_version", value: "1" },
      { key: "dropped_total", value: "0" },
      { key: "preview_secret", value: base64Url(randomBytes(32)) },
      { key: "sentinel_config", value: JSON.stringify(DEFAULT_SENTINEL) },
    ],
  };
}
