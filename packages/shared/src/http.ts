import express from "express";
import type { Server } from "node:http";
import type { Logger } from "./logger";
import { currentTrace, parseTraceparent, withTrace } from "./trace";
import type pg from "pg";

export interface ReadinessCheck { name: string; check: () => Promise<void> }

/** Express app with trace propagation, authentication session resolving, and separate liveness / readiness endpoints. */
export function createApp(opts: { service: string; checks?: ReadinessCheck[]; pool?: pg.Pool }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "5mb" }));
  app.use((req, res, next) => {
    withTrace(parseTraceparent(req.header("traceparent")), () => {
      res.setHeader("x-trace-id", currentTrace()!.traceId);
      next();
    });
  });

  // Authentication session middleware
  if (opts.pool) {
    app.use(async (req, res, next) => {
      const authHeader = req.header("authorization");
      const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : req.header("x-session-token");
      if (token) {
        try {
          const sessionRes = await opts.pool!.query(
            "select s.token, s.user_id, s.role, s.institution_id, s.expires_at, u.email, u.full_name, u.is_active from sessions s join users u on s.user_id = u.user_id where s.token = $1 and s.expires_at > now()",
            [token]
          );
          if (sessionRes.rows.length > 0) {
            const row = sessionRes.rows[0];
            (req as any).user = {
              userId: row.user_id,
              email: row.email,
              fullName: row.full_name,
              role: row.role,
              institutionId: row.institution_id,
              isActive: row.is_active,
            };
            (req as any).token = row.token;
          }
        } catch {
          // Ignore lookup errors
        }
      }
      next();
    });
  }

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

