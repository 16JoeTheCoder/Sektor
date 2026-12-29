import type { HostAdapter } from "@sektor/core";

/**
 * Site-owned HostAdapter entry point. Core upgrades never overwrite this file.
 * Standalone Sektor sites keep this default no-op adapter.
 */
export const hostAdapter: HostAdapter = {
  id: "default",
  name: "Sektor Standalone",
};
