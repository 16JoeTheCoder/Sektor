import type { AuthUser, ModuleManifest } from "@sektor/core";
import { createContext, useContext } from "react";

export interface AdminContextValue {
  me: AuthUser;
  modules: ModuleManifest[];
  reloadModules: () => Promise<void>;
  setModules: (modules: ModuleManifest[]) => void;
  canEdit: boolean;
  isOwner: boolean;
  /** Refreshes the status badge after something that can change it. */
  reloadStatus: () => void;
  openPalette: () => void;
  /** Screens that need the full width fold the sidebar while they are open. */
  setFocusMode: (on: boolean) => void;
}
export const AdminContext = createContext<AdminContextValue | null>(null);
export function useAdmin(): AdminContextValue {
  const value = useContext(AdminContext);
  if (!value) throw new Error("useAdmin must be used inside the admin shell");
  return value;
}
