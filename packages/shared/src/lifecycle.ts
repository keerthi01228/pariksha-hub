import type { Logger } from "./logger";
const hooks: Array<() => Promise<void> | void> = [];
let installed = false;
/** Register cleanup to run on SIGTERM / SIGINT (clean shutdown). */
export function onShutdown(log: Logger, fn: () => Promise<void> | void) {
  hooks.push(fn);
  if (installed) return;
  installed = true;
  const run = async (sig: string) => {
    log.info("shutdown requested", { signal: sig });
    for (const h of hooks.reverse()) { try { await h(); } catch (e) { log.error("shutdown hook failed", { err: String(e) }); } }
    process.exit(0);
  };
  process.on("SIGTERM", () => void run("SIGTERM"));
  process.on("SIGINT", () => void run("SIGINT"));
}
