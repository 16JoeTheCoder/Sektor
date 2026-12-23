// Boots the real built Worker with wrangler dev on a free port and a throwaway state directory.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const appDir = join(root, "apps/sektor");

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

export async function withWorker(run, opts = {}) {
  if (!existsSync(join(appDir, "dist/server/wrangler.json"))) throw new Error("Build first: corepack pnpm -r build");
  const port = await freePort();
  const inspectorPort = await freePort();
  const state = mkdtempSync(join(tmpdir(), "sektor-state-"));
  let log = "";
  const extraVars = Object.entries(opts.vars ?? {}).flatMap(([k, v]) => ["--var", `${k}:${v}`]);
  const isWin = process.platform === "win32";
  const wranglerArgs = [
    "wrangler", "dev",
    "--port", String(port),
    "--inspector-port", String(inspectorPort),
    "--ip", "127.0.0.1",
    "--persist-to", state,
    "--show-interactive-dev-session=false",
    ...extraVars,
  ];
  const child = isWin
    ? spawn("cmd.exe", ["/c", "npx", ...wranglerArgs], {
        cwd: appDir,
        env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
      })
    : spawn("npx", wranglerArgs, {
        cwd: appDir,
        detached: true,
        env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
      });
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const stop = () => {
    try {
      if (isWin && child.pid) {
        execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } else if (child.pid) {
        process.kill(-child.pid, "SIGKILL");
      }
    } catch { /* already gone */ }
    try { rmSync(state, { recursive: true, force: true }); } catch { /* windows lock cleanup */ }
  };
  const onSignal = () => { stop(); process.exit(130); };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const base = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      try { const r = await fetch(`${base}/api/auth/status`); if (r.ok) break; if (r.status === 422) { console.error(await r.text()); throw new Error("bootstrap 422"); } } catch (e) { if (String(e).includes("bootstrap")) throw e; }
      if (Date.now() > deadline) throw new Error(`Worker did not start.\n${log.slice(-3000)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
    return await run({ base, log: () => log });
  } catch (error) {
    console.error(log.split("\n").filter((l) => /error|exception/i.test(l)).slice(-15).join("\n"));
    throw error;
  } finally {
    stop();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
/** A real RGB PNG: a two-colour diagonal gradient. */
export function makePng(width, height, from = [18, 35, 74], to = [56, 189, 248]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const t = (x / width + y / height) / 2;
      for (let c = 0; c < 3; c++) raw[y * (width * 3 + 1) + 1 + x * 3 + c] = Math.round(from[c] + (to[c] - from[c]) * t);
    }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
