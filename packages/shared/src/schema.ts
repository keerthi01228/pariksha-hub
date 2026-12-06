import { sql } from "drizzle-orm";
import { bigserial, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** Transactional outbox: written in the same transaction as the state change it announces (ARC-09). */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    eventId: uuid("event_id").notNull().unique(),
    type: text("type").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    producer: text("producer").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    aggregateSeq: integer("aggregate_seq").notNull().default(1),
    traceId: text("trace_id").notNull(),
    causationId: uuid("causation_id"),
    routingKey: text("routing_key").notNull(),
    payload: jsonb("payload").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [index("outbox_unpublished_idx").on(t.id).where(sql`${t.publishedAt} is null`)],
);

/** Durable consumer inbox: a unique (consumer group, event id) row committed with the consumer's own state change. */
export const inboxEvents = pgTable(
  "inbox_events",
  {
    consumerGroup: text("consumer_group").notNull(),
    eventId: uuid("event_id").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.consumerGroup, t.eventId] })],
);
