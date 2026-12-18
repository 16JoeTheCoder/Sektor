// @ts-check
import cloudflare from "@astrojs/cloudflare";
import node from "@astrojs/node";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import { sektorDescriptor } from "@sektor/plugin";
import { sektor } from "@sektor/plugin/integration";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import emdash, { local as localStorage } from "emdash/astro";
import { sqlite } from "emdash/db";

// Default dev (`pnpm dev`) runs the real Workers runtime locally (workerd + miniflare D1/KV/R2).
// SEKTOR_LOCAL=1 switches to plain Node.js 22.23+ with a SQLite file + local uploads
// (no workerd, no Cloudflare account). Both paths use the same Sektor plugin code.
const local = process.env.SEKTOR_LOCAL === "1";

export default defineConfig({
	output: "server",
	// Free tier only: no Cloudflare Images binding (passthrough), sessions share the SEKTOR_KV namespace.
	adapter: local
		? node({ mode: "standalone" })
		: cloudflare({ imageService: "passthrough", sessionKVBindingName: "SEKTOR_KV" }),
	integrations: [
		react(),
		sektor(),
		emdash({
			database: local ? sqlite({ url: "file:./.data/sektor.db" }) : d1({ binding: "DB", session: "auto" }),
			storage: local
				? localStorage({ directory: "./.data/uploads", baseUrl: "/_emdash/api/media/file" })
				: r2({ binding: "MEDIA" }),
			plugins: [sektorDescriptor({ kvBinding: "SEKTOR_KV" })],
		}),
	],
	vite: {
		plugins: [tailwindcss()],
	},
	devToolbar: { enabled: false },
});
