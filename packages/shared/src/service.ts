import type express from "express";
import type { ConsumeMessage } from "amqplib";
import type pg from "pg";
import type { Redis } from "ioredis";
import type { S3Client } from "@aws-sdk/client-s3";
import { assertTopology, connectAmqp, consumeJson, type Amqp, type TopologySpec } from "./amqp";
import { env, envInt } from "./config";
import { createPool, runMigrations, waitForDb, type Tx } from "./db";
import type { EventEnvelope } from "./events";
import { processOnce } from "./inbox";
import { createApp, listen } from "./http";
import { onShutdown } from "./lifecycle";
import { createLogger, type Logger } from "./logger";
import { startOutboxRelay } from "./outbox";
import { createRedis } from "./redis";
import { createS3, ensureBucket } from "./s3";

export interface EventConsumer { queue: string; group: string; handle: (tx: Tx, e: EventEnvelope, raw: ConsumeMessage) => Promise<void> }
export interface ServiceOptions {
  service: string;
  port: number;
  migrationsFolder: string;
  exchange: string;
  topology?: TopologySpec;
  buckets?: string[];
  consumers?: EventConsumer[];
}
export interface ServiceContext { app: express.Express; pool: pg.Pool; amqp: Amqp; redis: Redis; s3: S3Client; log: Logger; start(): Promise<void> }

export const s3FromEnv = () => createS3({ endpoint: env("S3_ENDPOINT"), accessKey: env("S3_ACCESS_KEY"), secretKey: env("S3_SECRET_KEY") });

/** Common service bootstrap: connect to its OWN database, migrate, assert topology, run the outbox relay and inbox consumers. */
export async function initService(o: ServiceOptions): Promise<ServiceContext> {
  const log = createLogger(o.service);
  const pool = createPool(env("DATABASE_URL"));
  await waitForDb(pool, log);
  await runMigrations(pool, o.migrationsFolder, log);
  const amqp = await connectAmqp(env("AMQP_URL"), log);
  const redis = createRedis(env("REDIS_URL"));
  const s3 = s3FromEnv();
  await assertTopology(amqp.channel, { exchanges: [o.exchange, ...(o.topology?.exchanges ?? [])], queues: o.topology?.queues });
  for (const b of o.buckets ?? []) await ensureBucket(s3, b);
  const relay = startOutboxRelay({ pool, channel: amqp.channel, exchange: o.exchange, log, intervalMs: envInt("OUTBOX_POLL_MS", 300) });
  for (const c of o.consumers ?? []) {
    await consumeJson<EventEnvelope>(amqp.channel, c.queue, async (e, raw) => {
      const r = await processOnce(pool, c.group, e.eventId, (tx) => c.handle(tx, e, raw));
      log.info("event processed", { type: e.type, eventId: e.eventId, result: r });
    }, { log, prefetch: 10 });
  }
  const app = createApp({ service: o.service, pool, checks: [
    { name: "postgres", check: async () => { await pool.query("select 1"); } },
    { name: "redis", check: async () => { if ((await redis.ping()) !== "PONG") throw new Error("redis"); } },
    { name: "broker", check: async () => { await amqp.channel.checkExchange(o.exchange); } },
  ] });
  onShutdown(log, async () => { await relay.stop(); await amqp.close().catch(() => undefined); await pool.end(); redis.disconnect(); });
  return { app, pool, amqp, redis, s3, log, start: async () => { await listen(app, o.port, log); } };
}
