import amqplib from "amqplib";
import type { Channel, ConsumeMessage } from "amqplib";
import type { Logger } from "./logger";
import { sleep } from "./config";
import { toTraceparent, withTrace, currentTrace, newTraceId } from "./trace";

export type ConfirmChannel = Channel & { waitForConfirms(): Promise<void> };
export interface Amqp { channel: ConfirmChannel; close(): Promise<void> }

/** Connect with retry. If the connection later drops the process exits so the container supervisor restarts it. */
export async function connectAmqp(url: string, log: Logger, attempts = 60): Promise<Amqp> {
  for (let i = 1; ; i++) {
    try {
      const conn = await amqplib.connect(url);
      const channel = (await conn.createConfirmChannel()) as unknown as ConfirmChannel;
      conn.on("error", (e: Error) => log.error("amqp connection error", { err: String(e) }));
      conn.on("close", () => { log.error("amqp connection closed, exiting"); process.exit(1); });
      return { channel, close: async () => { conn.removeAllListeners("close"); await conn.close(); } };
    } catch (e) {
      if (i >= attempts) throw e;
      log.warn("broker not ready, retrying", { attempt: i });
      await sleep(1000);
    }
  }
}

export interface TopologySpec {
  exchanges?: string[];
  /** Durable quorum queues, each with a companion <name>.dlq. */
  queues?: Array<{ name: string; bind?: Array<{ exchange: string; routingKey: string }> }>;
}

export async function assertTopology(ch: Channel, spec: TopologySpec) {
  for (const ex of spec.exchanges ?? []) await ch.assertExchange(ex, "topic", { durable: true });
  for (const q of spec.queues ?? []) {
    await ch.assertQueue(q.name, { durable: true, arguments: { "x-queue-type": "quorum" } });
    await ch.assertQueue(`${q.name}.dlq`, { durable: true, arguments: { "x-queue-type": "quorum" } });
    for (const b of q.bind ?? []) await ch.bindQueue(q.name, b.exchange, b.routingKey);
  }
}

/** Publish a JSON job directly to a work queue with a broker confirm. The current trace ID travels in headers. */
export async function publishJob(ch: ConfirmChannel, queue: string, body: unknown, extraHeaders: Record<string, unknown> = {}) {
  const trace = currentTrace();
  ch.sendToQueue(queue, Buffer.from(JSON.stringify(body)), {
    persistent: true, contentType: "application/json",
    headers: { traceId: trace?.traceId ?? newTraceId(), traceparent: trace ? toTraceparent(trace) : undefined, ...extraHeaders },
  });
  await ch.waitForConfirms();
}

export interface ConsumeOptions { prefetch?: number; maxAttempts?: number; baseDelayMs?: number; log: Logger }

/**
 * Consume JSON messages with manual acknowledgement. On handler failure: retry with exponential back-off
 * (republish with an attempt counter, then ack) and after maxAttempts route the message to <queue>.dlq.
 * A crash before the ack leaves the message unacknowledged, so the broker redelivers it to another consumer.
 */
export async function consumeJson<T>(ch: ConfirmChannel, queue: string, handler: (msg: T, m: ConsumeMessage) => Promise<void>, opts: ConsumeOptions) {
  await ch.prefetch(opts.prefetch ?? 5);
  const maxAttempts = opts.maxAttempts ?? 5;
  await ch.consume(queue, (m) => {
    if (!m) return;
    const parentTrace = m.properties.headers?.traceId as string | undefined;
    void withTrace(parentTrace ? { traceId: parentTrace } : undefined, async () => {
      const attempt = Number(m.properties.headers?.["x-attempts"] ?? 0) + 1;
      try {
        await handler(JSON.parse(m.content.toString()) as T, m);
        ch.ack(m);
      } catch (e) {
        const headers = { ...m.properties.headers, "x-attempts": attempt, "x-error": String(e).slice(0, 500) };
        try {
          if (attempt >= maxAttempts) {
            opts.log.error("message dead-lettered", { queue, attempt, err: String(e) });
            ch.sendToQueue(`${queue}.dlq`, m.content, { persistent: true, headers });
          } else {
            opts.log.warn("handler failed, retrying", { queue, attempt, err: String(e) });
            await sleep((opts.baseDelayMs ?? 200) * 2 ** (attempt - 1));
            ch.sendToQueue(queue, m.content, { persistent: true, headers });
          }
          await ch.waitForConfirms();
          ch.ack(m);
        } catch (e2) {
          opts.log.error("retry/dead-letter publish failed; message left for redelivery", { err: String(e2) });
          ch.nack(m, false, true);
        }
      }
    });
  });
}
