/**
 * Virtual modules provided by the `sektor()` Astro integration (see src/integration).
 * They resolve to the host site's `src/sektor/site.ts` and `src/sektor/admin.ts`.
 * Typed as `unknown` on purpose: both are validated at runtime before use.
 */
declare module "virtual:sektor/site" {
	const site: unknown;
	export default site;
}

declare module "virtual:sektor/admin" {
	const admin: unknown;
	export default admin;
}

/** Present only inside workerd; probed dynamically for an optional KV binding. */
declare module "cloudflare:workers" {
	export const env: Record<string, unknown>;
}
