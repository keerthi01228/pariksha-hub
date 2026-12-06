/** Envelope carried by every cross-service event (Part 5 §4.1). Publication is at least once; eventId is stable. */
export interface EventEnvelope<T = unknown> {
  eventId: string;
  type: string;
  schemaVersion: number;
  producer: string;
  aggregateType: string;
  aggregateId: string;
  aggregateSeq: number;
  occurredAt: string;
  traceId: string;
  causationId?: string | null;
  payload: T;
}
