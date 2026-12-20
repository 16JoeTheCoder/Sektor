import type { ThemeTokens } from "@sektor/core";
import interExt from "@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?url";
import inter from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import monoExt from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-ext-wght-normal.woff2?url";
import mono from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2?url";
import groteskExt from "@fontsource-variable/space-grotesk/files/space-grotesk-latin-ext-wght-normal.woff2?url";
import grotesk from "@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2?url";
import { themeVars } from "./theme-vars";

const FILES: Record<string, { latin: string; ext: string; weight: string }> = {
  Inter: { latin: inter, ext: interExt, weight: "100 900" },
  "Space Grotesk": { latin: grotesk, ext: groteskExt, weight: "300 700" },
  "JetBrains Mono": { latin: mono, ext: monoExt, weight: "100 800" },
};
const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const EXT = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

/** Inline CSS and preload list for the active theme. Always declares JetBrains Mono for metrics & code. */
export function themeAssets(tokens: ThemeTokens): { css: string; preload: string[] } {
  const primary = [...new Set([tokens.fontDisplay, tokens.fontBody])];
  const declared = [...new Set([...primary, "JetBrains Mono"])].flatMap((name) => {
    const file = FILES[name];
    return file ? [{ name, file }] : [];
  });
  const faces = declared.map(({ name, file }) => {
    const face = (url: string, range: string) =>
      `@font-face{font-family:"${name}";font-style:normal;font-display:swap;font-weight:${file.weight};src:url("${url}") format("woff2");unicode-range:${range}}`;
    return face(file.ext, EXT) + face(file.latin, LATIN);
  });
  const vars = Object.entries(themeVars(tokens)).map(([name, value]) => `${name}:${value}`).join(";");
  const preload = primary.flatMap((name) => (FILES[name] ? [FILES[name].latin] : []));
  return { css: `${faces.join("")}:root{${vars}}`, preload };
}
