import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

// Keep the supervisor independent of database initialization and SDK failures.
const worker = new URL("./openai-bridge-worker." + (import.meta.url.endsWith(".ts") ? "ts" : "js"), import.meta.url);
const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => stop.abort());
}

let failures = 0;
while (!stop.signal.aborted) {
  const started = Date.now();
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(worker)], { windowsHide: true, stdio: ["ignore", "inherit", "inherit", "ipc"] });
    const terminate = () => child.kill();
    stop.signal.addEventListener("abort", terminate, { once: true });
    child.on("error", error => console.error("Bridge worker error", error.message));
    child.once("close", status => {
      stop.signal.removeEventListener("abort", terminate);
      resolve(status);
    });
  });
  // A duplicate instance or revoked local access must stay stopped.
  if (stop.signal.aborted || code === 0 || code === 2) {
    process.exitCode = code ?? 0;
    break;
  }
  if (Date.now() - started > 120_000) failures = 0;
  const wait = Math.min(60_000, 2000 * 2 ** failures++);
  console.error("SOL bridge worker stopped, retrying in", wait, "ms");
  await delay(wait, undefined, { signal: stop.signal }).catch(() => undefined);
}
