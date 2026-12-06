import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Channel } from "amqplib";
import type { Tx } from "./db";
import type { EventEnvelope } from "./events";
import type { Logger } from "./logger";
import { sleep } from "./config";
import { currentTrace, newTraceId } from "./trace";

export interface NewEvent {
  type: string;
  routingKey?: string;
  schemaVersion?: number;
  aggregateType: string;
  aggregateId: string;
  aggregateSeq?: number;
  causationId?: string | null;
  payload: unknown;
}

/** Insert an outbox row inside the caller's transaction. The eventId is assigned here and never changes. */
export async function enqueueEvent(tx: Tx, producer: string, e: NewEvent): Promise<string> {
  const eventId = randomUUID();
  await tx.query(
    `insert into outbox_events (event_id, type, schema_version, producer, aggregate_type, aggregate_id, aggregate_seq, trace_id, causation_id, routing_key, payload)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [eventId, e.type, e.schemaVersion ?? 1, producer, e.aggregateType, e.aggregateId, e.aggregateSeq ?? 1,
     currentTrace()?.traceId ?? newTraceId(), e.causationId ?? null, e.routingKey ?? e.type, JSON.stringify(e.payload)],
  );
  return eventId;
}

/**
 * Polling relay: lock a batch of unpublished rows (skipping rows another relay holds), publish with broker confirms,
 * then mark published. A crash after the confirm and before the mark re-publishes the same eventId, so delivery is
 * AT LEAST ONCE and consumers must deduplicate (inbox). Exactly-once broker delivery is not claimed.
 */
export function startOutboxRelay(opts: { pool: pg.Pool; channel: Channel & { waitForConfirms(): Promise<void> }; exchange: string; log: Logger; intervalMs?: number; batch?: number }) {
  let stopped = false;
  const { pool, channel, exchange, log } = opts;
  const loop = (async () => {
    while (!stopped) {
      let published = 0;
      try { published = await relayOnce(pool, channel, exchange, opts.batch ?? 100, log); }
      catch (e) { log.error("outbox relay error", { err: String(e) }); }
      if (published === 0) await sleep(opts.intervalMs ?? 300);
    }
  })();
  return { stop: async () => { stopped = true; await loop; } };
}

export async function relayOnce(pool: pg.Pool, channel: Channel & { waitForConfirms(): Promise<void> }, exchange: string, batch: number, log: Logger): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `select id, event_id, type, schema_version, producer, aggregate_type, aggregate_id, aggregate_seq, trace_id, causation_id, routing_key, payload, occurred_at
         from outbox_events where published_at is null order by id limit $1 for update skip locked`, [batch]);
    if (rows.length === 0) { await client.query("commit"); return 0; }
    for (const r of rows) {
      const env: EventEnvelope = {
        eventId: r.event_id, type: r.type, schemaVersion: r.schema_version, producer: r.producer,
        aggregateType: r.aggregate_type, aggregateId: r.aggregate_id, aggregateSeq: r.aggregate_seq,
        occurredAt: new Date(r.occurred_at).toISOString(), traceId: r.trace_id, causationId: r.causation_id, payload: r.payload,
      };
      channel.publish(exchange, r.routing_key, Buffer.from(JSON.stringify(env)), {
        persistent: true, contentType: "application/json", messageId: r.event_id, headers: { traceId: r.trace_id },
      });
    }
    await channel.waitForConfirms();
    await client.query("update outbox_events set published_at = now(), attempts = attempts + 1 where id = any($1::bigint[])", [rows.map((r) => r.id)]);
    await client.query("commit");
    log.info("outbox published", { count: rows.length });
    return rows.length;
  } catch (e) {
    await client.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
