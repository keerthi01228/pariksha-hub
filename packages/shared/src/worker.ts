import type { ConsumeMessage } from "amqplib";
import type pg from "pg";
import type { Redis } from "ioredis";
import { assertTopology, connectAmqp, consumeJson, type Amqp } from "./amqp";
import { env, envInt } from "./config";
import { createPool, waitForDb } from "./db";
import { createApp, listen } from "./http";
import { onShutdown } from "./lifecycle";
import { createLogger, type Logger } from "./logger";
import { createRedis } from "./redis";

export interface WorkerContext { pool: pg.Pool; amqp: Amqp; redis: Redis; log: Logger }
export interface WorkerOptions {
  name: string;
  queue: string;
  healthPort: number;
  prefetch?: number;
  handle: (job: { type: string; [k: string]: unknown }, ctx: WorkerContext, raw: ConsumeMessage) => Promise<void>;
}

/**
 * A queue-fed worker: its own process, its own queue, manual ack, retry with back-off, dead-letter queue.
 * Workers read the service's own database (DATABASE_URL) and never another service's.
 * The `smoke.ping` job type is foundation scaffolding used by the smoke test.
 */
export async function runWorker(o: WorkerOptions) {
  const log = createLogger(o.name);
  const pool = createPool(env("DATABASE_URL"), 5);
  await waitForDb(pool, log);
  const amqp = await connectAmqp(env("AMQP_URL"), log);
  const redis = createRedis(env("REDIS_URL"));
  await assertTopology(amqp.channel, { queues: [{ name: o.queue }] });
  const ctx: WorkerContext = { pool, amqp, redis, log };
  await consumeJson<{ type: string }>(amqp.channel, o.queue, async (job, raw) => {
    if (job.type === "smoke.ping") { await redis.incr(`smoke:worker:${o.name}`); log.info("smoke ping handled"); return; }
    if (job.type === "smoke.fail") throw new Error("injected failure");
    await o.handle(job, ctx, raw);
  }, { log, prefetch: o.prefetch ?? 5, maxAttempts: envInt("WORKER_MAX_ATTEMPTS", 3), baseDelayMs: envInt("WORKER_BACKOFF_MS", 100) });
  const app = createApp({ service: o.name, checks: [
    { name: "postgres", check: async () => { await pool.query("select 1"); } },
    { name: "redis", check: async () => { if ((await redis.ping()) !== "PONG") throw new Error("redis"); } },
  ] });
  // Non-production fault injection: hard-exit without acknowledging (simulates a killed worker). Disabled unless ENABLE_CONTROL=true.
  if (env("ENABLE_CONTROL", "false") === "true") app.post("/control/crash", (_req, res) => { res.json({ crashing: true }); setTimeout(() => process.exit(137), 10); });
  onShutdown(log, async () => { await amqp.close().catch(() => undefined); await pool.end(); redis.disconnect(); });
  await listen(app, o.healthPort, log);
  log.info("worker started", { queue: o.queue });
}
