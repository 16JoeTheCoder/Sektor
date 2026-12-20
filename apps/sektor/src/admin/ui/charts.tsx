import type { ReactNode } from "react";
import { Area, AreaChart, ResponsiveContainer } from "recharts";
import type { TooltipContentProps } from "recharts";

/** Chart palette, checked for separation and contrast on the card color. Status colors are never used for series. */
export const SERIES = ["#3b82f6", "#0fa3a3", "#9061f9", "#a8752c", "#5c8fd6"] as const;
export const CONTEXT = "#64748b";
export const AXIS = { stroke: "#1e2d4a", tick: { fill: "#8a9bbc", fontSize: 11 }, tickLine: false, axisLine: false } as const;
export const GRID = { stroke: "#1a2742", vertical: false } as const;
export const CURSOR = { stroke: "#5b75a8", strokeWidth: 1 } as const;

type TipProps = Partial<TooltipContentProps<number, string>> & { format?: (value: number, name: string) => string; title?: (label: string) => string };
export function ChartTip({ active, payload, label, format = String, title }: TipProps) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-lg border border-edge bg-raised px-3 py-2 text-xs shadow-lg shadow-black/40">
      {label !== undefined && <p className="mb-1 font-medium text-ink">{title ? title(String(label)) : String(label)}</p>}
      {payload.map((entry) => (
        <p key={String(entry.name)} className="flex items-center gap-2 text-soft">
          <span className="h-0.5 w-3 rounded-full" style={{ background: entry.color ?? CONTEXT }} aria-hidden />
          {String(entry.name)}<span className="num ml-auto pl-4 text-ink">{format(Number(entry.value), String(entry.name))}</span>
        </p>
      ))}
    </div>
  );
}
export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-soft">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span className="w-3.5 border-t-2" style={{ borderColor: item.color, borderStyle: item.dashed ? "dashed" : "solid" }} aria-hidden />{item.label}
        </li>
      ))}
    </ul>
  );
}
/** Fixed-height parent so Recharts always has a size to measure. */
export function ChartBox({ height, label, children }: { height: number; label: string; children: ReactNode }) {
  return <div role="img" aria-label={label} className="w-full min-w-0" style={{ height }}><ResponsiveContainer width="100%" height="100%" minWidth={40} initialDimension={{ width: 320, height }}>{children as React.ReactElement}</ResponsiveContainer></div>;
}
export function Sparkline({ values, label, height = 40, color = SERIES[0] }: { values: number[]; label: string; height?: number; color?: string }) {
  const data = values.map((value, i) => ({ i, value }));
  return (
    <ChartBox height={height} label={label}>
      <AreaChart data={data} margin={{ top: 3, right: 2, bottom: 0, left: 2 }} accessibilityLayer={false}>
        <Area type="monotone" dataKey="value" stroke={color} strokeWidth={1.75} fill={color} fillOpacity={0.12} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ChartBox>
  );
}
export const SampleBadge = () => <span className="badge font-sans font-medium tracking-normal">Sample data</span>;
