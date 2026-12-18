// Cloudflare Worker entry: EmDash's worker handles fetch + the Cron Trigger heartbeat
// (scheduled publishing and plugin `cron` hooks, including Sektor maintenance + bandits).
// The free core exports no Durable Object classes, so the starter needs no paid bindings.
export { EmDashWorker as default } from "@emdash-cms/cloudflare/worker";

// Optional paid lock seam: uncomment together with the SEKTOR_COORDINATOR block in wrangler.jsonc.
// export { SektorSiteCoordinator } from "@sektor/plugin";
