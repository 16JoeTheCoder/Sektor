/** Copy-ready, scoped repair packets for coding agents ("Copy Self-Heal Agent Prompt"). */
import { truncate } from "@sektor/core";

export interface SelfHealPacket {
	filePath: string;
	sectionType: string;
	expectedSchemaDiff: string;
	failingSlug: string | null;
	reproPayload: unknown;
	exactCommandToVerify: string;
}

export interface SelfHealAlert {
	id: string;
	kind: "registry" | "legacy" | "policy";
	severity: "error" | "warning";
	title: string;
	packet: SelfHealPacket;
}

export function formatSelfHealPrompt(alert: SelfHealAlert): string {
	const { packet } = alert;
	return [
		`You are repairing a Sektor site (Code Lane). Scope: ONLY the files named below.`,
		`Problem: ${alert.title}`,
		`filePath: ${packet.filePath}`,
		`sectionType: ${packet.sectionType}`,
		`expectedSchemaDiff: ${packet.expectedSchemaDiff}`,
		`failingSlug: ${packet.failingSlug ?? "(none)"}`,
		"reproPayload:",
		"```json",
		truncate(JSON.stringify(packet.reproPayload, null, 2), 4000),
		"```",
		`Verify with: ${packet.exactCommandToVerify}`,
		"Do not change unrelated sections. Commit only after the verify command exits 0.",
	].join("\n");
}
