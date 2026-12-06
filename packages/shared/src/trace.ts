import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

/** One trace ID follows a request through HTTP headers, event envelopes, job headers and logs (ARC-16). */
export interface TraceContext { traceId: string; spanId: string }
const als = new AsyncLocalStorage<TraceContext>();
export const newTraceId = () => randomBytes(16).toString("hex");
export const newSpanId = () => randomBytes(8).toString("hex");
export const currentTrace = (): TraceContext | undefined => als.getStore();
export function withTrace<T>(parent: { traceId?: string } | undefined, fn: () => T): T {
  return als.run({ traceId: parent?.traceId ?? newTraceId(), spanId: newSpanId() }, fn);
}
/** Parse a W3C traceparent header: 00-<32 hex trace id>-<16 hex span id>-<flags>. */
export function parseTraceparent(h?: string): { traceId: string } | undefined {
  const m = h?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/);
  return m ? { traceId: m[1] } : undefined;
}
export function toTraceparent(ctx: TraceContext): string {
  return `00-${ctx.traceId}-${ctx.spanId}-01`;
}
