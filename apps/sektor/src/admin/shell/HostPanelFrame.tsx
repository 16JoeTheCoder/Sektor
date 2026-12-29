import type { HostAdminPanel } from "@sektor/core";
import { ExternalLink, PanelTop, RefreshCw } from "lucide-react";
import { useState } from "react";
import { CUSTOM_CODE_SECTORS_ADMIN } from "../../sectors/custom/admin";
import { Empty } from "../ui/kit";

function isSafeSameOriginPath(path: string | undefined): path is string {
  return typeof path === "string" && path.startsWith("/") && !path.startsWith("//");
}

export function HostPanelFrame({ panel }: { panel: HostAdminPanel }) {
  const [reloadKey, setReloadKey] = useState(0);

  if (panel.mode === "react") {
    const CustomComponent = CUSTOM_CODE_SECTORS_ADMIN[panel.id];
    if (!CustomComponent) {
      return (
        <Empty
          icon={PanelTop}
          title={`${panel.label} is not registered`}
          body={`Register a React component for "${panel.id}" in apps/sektor/src/sectors/custom/admin.ts.`}
        />
      );
    }
    return <CustomComponent slug={panel.id} />;
  }

  const src = isSafeSameOriginPath(panel.src) ? panel.src : null;
  const popout = isSafeSameOriginPath(panel.popoutUrl) ? panel.popoutUrl : src;

  if (!src) {
    return (
      <Empty
        icon={PanelTop}
        title={`${panel.label} has no valid same-origin path`}
        body="Host iframe panels must declare a same-origin relative src path starting with /."
      />
    );
  }

  return (
    <div data-testid={`host-panel-${panel.id}`} className="flex h-[calc(100dvh-3.5rem)] flex-col overflow-hidden bg-canvas">
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-line bg-card px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[0.8125rem] font-semibold text-ink">{panel.label}</span>
          {panel.group && (
            <span className="hidden rounded bg-raised px-1.5 py-px text-2xs text-dim sm:inline">
              {panel.group}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="btn btn-plain btn-sm"
            aria-label={`Reload ${panel.label}`}
          >
            <RefreshCw size={13} aria-hidden />
            <span className="hidden sm:inline">Reload</span>
          </button>
          {popout && (
            <a
              href={popout}
              target="_blank"
              rel="noopener"
              className="btn btn-plain btn-sm"
            >
              <ExternalLink size={13} aria-hidden />
              <span>Open Fullscreen</span>
            </a>
          )}
        </div>
      </div>
      <iframe
        key={reloadKey}
        src={src}
        title={panel.label}
        allow={panel.iframeAllow ?? ""}
        className="min-h-0 w-full flex-1 border-0 bg-canvas"
      />
    </div>
  );
}
