import type pg from "pg";
import type { Tx } from "./db";

/**
 * Apply a consumed event at most once to the database: the inbox row and the consumer's state change commit in ONE
 * transaction. Redelivery of the same eventId returns "duplicate" and changes nothing.
 * This protects database effects only; external side effects need their own idempotency (finalized DRV-04).
 */
export async function processOnce(pool: pg.Pool, consumerGroup: string, eventId: string, apply: (tx: Tx) => Promise<void>): Promise<"applied" | "duplicate"> {
  const tx = await pool.connect();
  try {
    await tx.query("begin");
    const ins = await tx.query("insert into inbox_events (consumer_group, event_id) values ($1,$2) on conflict do nothing returning event_id", [consumerGroup, eventId]);
    if (ins.rowCount === 0) { await tx.query("commit"); return "duplicate"; }
    await apply(tx);
    await tx.query("commit");
    return "applied";
  } catch (e) {
    await tx.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    tx.release();
  }
}
