import type { ThemeTokens } from "@sektor/core";

const STACKS: Record<ThemeTokens["fontBody"], string> = {
  Inter: '"Inter",system-ui,sans-serif',
  "Space Grotesk": '"Space Grotesk",system-ui,sans-serif',
  "JetBrains Mono": '"JetBrains Mono",ui-monospace,monospace',
  System: "system-ui,-apple-system,Segoe UI,sans-serif",
};
const HEX = /^#[0-9a-f]{6}$/i;
const color = (value: string, fallback: string) => (HEX.test(value) ? value : fallback);

function isLight(value: string): boolean {
  const n = Number.parseInt(value.slice(1), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) > 140;
}

/** Theme tokens as CSS custom properties. Shared by the public layout and the live preview. */
export function themeVars(tokens: ThemeTokens): Record<string, string> {
  const canvas = color(tokens.canvas, "#070C17");
  return {
    "--canvas": canvas,
    "--surface": color(tokens.surface, "#0F1830"),
    "--ink": color(tokens.ink, "#F1F5FB"),
    "--muted": color(tokens.muted, "#B4C1D6"),
    "--accent": color(tokens.accent, "#6CB0FF"),
    "--accent-ink": color(tokens.accentInk, "#04101F"),
    "--border": color(tokens.border, "#22314F"),
    "--radius": `${Math.min(32, Math.max(0, Number(tokens.radius) || 0))}px`,
    "--font-display": STACKS[tokens.fontDisplay] ?? STACKS.System,
    "--font-body": STACKS[tokens.fontBody] ?? STACKS.System,
    "color-scheme": isLight(canvas) ? "light" : "dark",
  };
}
