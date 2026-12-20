/**
 * `@sektor/plugin` server-safe public API (no React): the EmDash descriptor,
 * site-config helpers, registry loader and shared types.
 */
import type { PluginDescriptor } from "emdash";

import { SEKTOR_PLUGIN_ID, SEKTOR_VERSION, type SektorDescriptorOptions } from "./constants.js";

export { SEKTOR_PLUGIN_ID, SEKTOR_VERSION, type SektorDescriptorOptions } from "./constants.js";
export type { SektorPluginOptions } from "./plugin.js";
export {
	assertAdminConfig,
	assertSiteConfig,
	defineSektorAdmin,
	defineSektorSite,
	pathFor,
	type SektorAdminSiteConfig,
	type SektorFactsContract,
	type SektorSiteConfig,
	type SektorSiteInfo,
} from "./site-config.js";
export {
	SECTION_FILES,
	SectionManifestSchema,
	createSectionRegistry,
	type RegistryDriftAlert,
	type RegistryDriftCode,
	type SectionManifest,
	type SektorSectionRegistry,
} from "./registry/loader.js";
export { SEKTOR_MCP_SCOPE, SEKTOR_TOOL_NAMES, TOOL_DEFINITIONS, argKeyPaths, type SektorToolName } from "./mcp/tools.js";
export {
	SektorSiteCoordinator,
	createAdapterRegistry,
	createAnalyticsEngineSink,
	createBrowserRenderingOracle,
	createCloudflareWorkflowAdapter,
	createCoordinatorLockAdapter,
	createFtsMemoryAdapter,
	createImagesDeliveryHelper,
	createVectorizeMemoryAdapter,
	type ResolvedAdapters,
} from "./adapters/index.js";
export { SEKTOR_BEACON_SOURCE, TELEMETRY_PATH } from "./sentinel/beacon.js";
export { ingestTelemetry, recordHttpAnomaly, TelemetryPayloadSchema } from "./sentinel/ingest.js";
export { openDraftRepairPr, repairPrBody } from "./sentinel/github-pr.js";
export { runBanditCron, resolveBanditAssignment, applyBanditVariant, visitorHash, VISITOR_COOKIE } from "./bandits/service.js";
export { onBlogPublishLinkDrafts, weekly404ToRedirectDrafts, OPERATORS } from "./operators/runners.js";
export { resolvePreviewSecret, loadBranchOverlay } from "./branch/overlay.js";
export { SEKTOR_SCHEMA_VERSION, SEKTOR_TABLES } from "./db/schema.js";
export { createD1Driver, createKyselyDriver, type D1DatabaseLike, type SqlDriver, type SqlParam } from "./db/driver.js";
export { SektorRepository, createSqlLockAdapter } from "./db/repository.js";
export type { SlugIndexRow, SnapshotRow, RepairPacketRow, ExperimentRow, BranchRow, BranchEntryRow, ProposalRow } from "./db/repository.js";
export { formatSelfHealPrompt, type SelfHealAlert, type SelfHealPacket } from "./engine/self-heal.js";
export { PUBLISH_MIN_ROLE, type Principal, SektorService } from "./engine/service.js";
export { buildReviewInbox, executeReviewInboxAction } from "./inbox/service.js";
export { getActiveThemeState, updateActiveThemeState, loadActiveThemeCss, injectThemeOverrides, type ActiveThemeState } from "./theme/service.js";
export { listPresenceLeases, acquirePresenceLease, releasePresenceLease } from "./presence/service.js";
export { buildConnectAgentInfo } from "./connect/info.js";
export {
	MAX_DRIFT_SAMPLE_LIMIT,
	auditFrontendBackendDrift,
	collectDriftPages,
	repairFrontendBackendDrift,
	type DriftAuditOptions,
	type DriftAuditReport,
	type DriftBrokenMediaSample,
	type DriftFactRefSample,
	type DriftPageInput,
	type DriftRepairOptions,
	type DriftRepairReport,
	type DriftSlugSample,
	type DriftStaticImageSample,
} from "./sync/drift.js";
export { mediaIndexRow, aspectRatioOf, tagsFor, type MediaItemLike } from "./engine/media.js";

/**
 * Build-time EmDash plugin descriptor for `astro.config.mjs`:
 * `emdash({ plugins: [sektorDescriptor()] })`. EmDash loads the runtime with
 * `createPlugin(options)` from `@sektor/plugin/runtime`.
 */
export function sektorDescriptor(options: SektorDescriptorOptions = {}): PluginDescriptor<SektorDescriptorOptions> {
	return {
		id: SEKTOR_PLUGIN_ID,
		version: SEKTOR_VERSION,
		displayName: "Sektor",
		description: "Memory-first, agent-native section CMS for EmDash.",
		entrypoint: "@sektor/plugin/runtime",
		format: "native",
		options,
		adminEntry: "@sektor/plugin/admin",
		adminPages: [{ path: "/health", label: "Sektor Mission Control", icon: "heartbeat" }],
		fieldWidgets: [{ name: "section-composer", label: "Sektor Section Composer", fieldTypes: ["json"] }],
	};
}
