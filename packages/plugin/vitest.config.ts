import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/**/*.test.ts"],
		testTimeout: 90_000,
		hookTimeout: 90_000,
		pool: "forks",
		// The starter's site config reads theme.css via `?raw`; vitest blanks CSS unless included.
		css: { include: [/theme\.css/] },
	},
});
