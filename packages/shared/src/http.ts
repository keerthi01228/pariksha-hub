import express from "express";
import type { Server } from "node:http";
import type { Logger } from "./logger";
import { currentTrace, parseTraceparent, withTrace } from "./trace";

export interface ReadinessCheck { name: string; check: () => Promise<void> }

/** Express app with trace propagation and separate liveness / readiness endpoints. */
export function createApp(opts: { service: string; checks?: ReadinessCheck[] }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "5mb" }));
  app.use((req, res, next) => {
    withTrace(parseTraceparent(req.header("traceparent")), () => {
      res.setHeader("x-trace-id", currentTrace()!.traceId);
      next();
    });
  });
  app.get("/health/live", (_req, res) => { res.json({ status: "ok", service: opts.service }); });
  app.get("/health/ready", async (_req, res) => {
    const failures: string[] = [];
    for (const c of opts.checks ?? []) {
      try {
        await Promise.race([c.check(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 2000))]);
      } catch { failures.push(c.name); }
    }
    res.status(failures.length ? 503 : 200).json({ status: failures.length ? "not_ready" : "ready", service: opts.service, failing: failures });
  });
  return app;
}

export function listen(app: express.Express, port: number, log: Logger): Promise<Server> {
  return new Promise((resolve) => {
    const server = app.listen(port, () => { log.info("http listening", { port }); resolve(server); });
  });
}
