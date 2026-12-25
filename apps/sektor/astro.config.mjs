// @ts-check
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

// v2.4.0: hash of the site-owned files (custom code Sectors). A direct upgrade refuses when it differs from the
// pristine hash in the signed release, because replacing the bundle would remove the site's own code.
const customDir = new URL("./src/sectors/custom/", import.meta.url);
const siteOwnedHash = createHash("sha256");
for (const name of readdirSync(customDir).filter((n) => /\.(ts|tsx)$/.test(n)).sort()) siteOwnedHash.update(name).update(readFileSync(new URL(name, customDir)));

export default defineConfig({
  output: "server",
  trailingSlash: "ignore",
  adapter: cloudflare({ imageService: "passthrough", sessionKVBindingName: "KV" }),
  integrations: [react()],
  // CSRF is enforced by the Hono layer for every mutation, including /preview.
  security: { checkOrigin: true },
  vite: { plugins: [tailwindcss()], define: { __SEKTOR_SITE_OWNED_HASH__: JSON.stringify(siteOwnedHash.digest("hex")) } },
  devToolbar: { enabled: false },
});
