/**
 * Host Adapter admin panels discovery and diagnostics routes:
 * - GET /api/host/panels (authenticated — role & hostRoles filtered)
 * - GET /api/host/doctor (owner only via ROLE_OWNER_ONLY in auth.ts)
 */
import type { Hono } from "hono";
import {
  APP_VERSION, BRIEF_TOKEN_BUDGET, MCP_TOOLS,
  type HostAdapter, type HostAdminPanel, type HostDoctorReport, type Role,
} from "@sektor/core";
import { hostAdapter } from "../host/adapter";
import { reply, type AppEnv } from "./http";
import { backupTableNames, checkD1TableCollisions } from "./tables";

const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

export function filterHostPanels(
  host: HostAdapter,
  role: Role,
  hostRoles: readonly string[] = [],
): HostAdminPanel[] {
  const panels = host.adminPanels ?? [];
  const roleSet = new Set(hostRoles);
  return panels
    .filter((panel) => {
      const required: Role = panel.requiredRole ?? "viewer";
      if (ROLE_RANK[role] < ROLE_RANK[required]) return false;
      if (panel.requiredHostRoles && panel.requiredHostRoles.length > 0) {
        if (!panel.requiredHostRoles.some((allowed) => roleSet.has(allowed))) return false;
      }
      return true;
    })
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
    .map((panel) => ({
      ...panel,
      group: panel.group ?? host.name,
    }));
}

export function registerHostDoctor(app: Hono<AppEnv>): void {
  app.get("/api/host/panels", (c) => {
    const principal = c.get("principal");
    const host = c.get("host") ?? hostAdapter;
    const hostRoles = principal.kind === "user" ? (principal.user.hostRoles ?? []) : [];
    const panels = filterHostPanels(host, principal.role, hostRoles);
    return reply(c, "GET /api/host/panels", panels);
  });

  app.get("/api/host/doctor", async (c) => {
    const host = c.get("host") ?? hostAdapter;
    const backupTables = backupTableNames(host.backupTables);
    const [d1Collisions, hostChecks] = await Promise.all([
      checkD1TableCollisions(c.env.DB, host.backupTables),
      host.healthChecks
        ? host.healthChecks(c.env as unknown as Record<string, unknown>).catch((error: unknown) => [
            { name: "host.healthChecks", ok: false, detail: error instanceof Error ? error.message : "Health check threw an error." },
          ])
        : Promise.resolve([]),
    ]);

    const report: HostDoctorReport = {
      version: APP_VERSION,
      hostId: host.id,
      hostName: host.name,
      adminPanelsCount: (host.adminPanels ?? []).length,
      mcpActionsCount: (host.mcpActions ?? []).length,
      mcpToolCount: MCP_TOOLS.length,
      briefTokenBudget: BRIEF_TOKEN_BUDGET,
      backupTablesCount: backupTables.length,
      d1Collisions,
      hostChecks,
    };
    return reply(c, "GET /api/host/doctor", report);
  });
}
