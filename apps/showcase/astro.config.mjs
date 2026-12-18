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

const local = process.env.SEKTOR_LOCAL === "1";

export default defineConfig({
	output: "server",
	// Workers Free: passthrough image service (no Images binding), sessions share SEKTOR_KV.
	adapter: local
		? node({ mode: "standalone" })
		: cloudflare({ imageService: "passthrough", sessionKVBindingName: "SEKTOR_KV" }),
	integrations: [
		react(),
		sektor(),
		emdash({
			database: local ? sqlite({ url: "file:./.data/sektor-showcase.db" }) : d1({ binding: "DB", session: "auto" }),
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
