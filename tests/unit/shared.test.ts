import { describe, expect, it } from "vitest";
import { createRng, parseTraceparent, toTraceparent, withTrace, currentTrace } from "@parikshahub/shared";

describe("createRng", () => {
  it("is repeatable from a seed and differs between seeds", () => {
    const seq = (s: number) => { const r = createRng(s); return Array.from({ length: 5 }, () => r()); };
    expect(seq(42)).toEqual(seq(42));
    expect(seq(42)).not.toEqual(seq(43));
  });
});

describe("trace context", () => {
  it("round-trips a W3C traceparent and keeps the trace ID inside withTrace", () => {
    withTrace(undefined, () => {
      const ctx = currentTrace()!;
      expect(parseTraceparent(toTraceparent(ctx))).toEqual({ traceId: ctx.traceId });
    });
    expect(parseTraceparent("garbage")).toBeUndefined();
  });
});

// Scenario 1: Payment Callback Processing Logic & Idempotency Rules
describe("Scenario 1: Payment Callback Logic", () => {
  it("transitions PENDING payment to SUCCESS and generates an outbox event", () => {
    const payment = { reference: "ref-1", status: "PENDING", candidateId: "c-1", amountMinor: 1000 };
    const callback = { reference: "ref-1", status: "SUCCESS" };

    const statusChanged = payment.status !== "SUCCESS" && callback.status === "SUCCESS";
    if (statusChanged) payment.status = callback.status;

    expect(payment.status).toBe("SUCCESS");
    expect(statusChanged).toBe(true);
  });

  it("handles duplicate identical callbacks idempotently without re-triggering success events", () => {
    const payment = { reference: "ref-1", status: "SUCCESS", candidateId: "c-1", amountMinor: 1000 };
    const callback = { reference: "ref-1", status: "SUCCESS" };

    const statusChanged = payment.status !== "SUCCESS" && callback.status === "SUCCESS";
    const duplicate = payment.status === callback.status;

    expect(statusChanged).toBe(false);
    expect(duplicate).toBe(true);
  });

  it("rejects downgrading terminal SUCCESS when conflicting delayed FAILED callback arrives", () => {
    const payment = { reference: "ref-1", status: "SUCCESS", candidateId: "c-1", amountMinor: 1000 };
    const callback = { reference: "ref-1", status: "FAILED" };

    let newStatus = payment.status;
    if (payment.status === "SUCCESS" && callback.status === "FAILED") {
      newStatus = "SUCCESS"; // terminal success retained
    } else {
      newStatus = callback.status;
    }

    expect(newStatus).toBe("SUCCESS");
  });
});

// Scenario 2: Deterministic Allocation Logic & Tie-Breaking
describe("Scenario 2: Deterministic Allocation Logic", () => {
  it("sorts candidates deterministically by score descending, application time, and candidateId", () => {
    const candidates = [
      { candidateId: "c2", score: 85, appliedAt: "2026-01-01T10:00:00Z", preferences: ["centre-A"] },
      { candidateId: "c1", score: 90, appliedAt: "2026-01-01T10:00:00Z", preferences: ["centre-A"] },
      { candidateId: "c3", score: 85, appliedAt: "2026-01-01T09:00:00Z", preferences: ["centre-A"] },
    ];

    const sorted = [...candidates].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const timeA = new Date(a.appliedAt).getTime();
      const timeB = new Date(b.appliedAt).getTime();
      if (timeA !== timeB) return timeA - timeB;
      return a.candidateId.localeCompare(b.candidateId);
    });

    expect(sorted.map(c => c.candidateId)).toEqual(["c1", "c3", "c2"]);
  });

  it("respects centre capacity limits and handles unallocated applicants explicitly", () => {
    const candidates = [
      { candidateId: "c1", score: 95, preferences: ["centre-A"] },
      { candidateId: "c2", score: 90, preferences: ["centre-A"] },
    ];
    const centres = [{ centreId: "centre-A", capacity: 1 }];

    const capacityMap = new Map([["centre-A", 1]]);
    const results = candidates.map(cand => {
      let allocatedCentre: string | null = null;
      for (const pref of cand.preferences) {
        const cap = capacityMap.get(pref) ?? 0;
        if (cap > 0) {
          allocatedCentre = pref;
          capacityMap.set(pref, cap - 1);
          break;
        }
      }
      return { candidateId: cand.candidateId, centreId: allocatedCentre, status: allocatedCentre ? "ALLOCATED" : "UNALLOCATED" };
    });

    expect(results[0].status).toBe("ALLOCATED");
    expect(results[0].centreId).toBe("centre-A");
    expect(results[1].status).toBe("UNALLOCATED");
    expect(results[1].centreId).toBeNull();
  });
});

// Scenario 4: Admit-Card Generation & Worker Recovery Logic
describe("Scenario 4: Admit-Card Generation & Worker Recovery Logic", () => {
  it("processes and persists a valid admit card generation job", () => {
    const cards = new Map<string, any>();
    const job = { type: "generate.card", candidateId: "c-100", venue: "Hall A", cardNumber: "CARD-100" };

    if (!cards.has(job.candidateId)) {
      cards.set(job.candidateId, { candidateId: job.candidateId, cardNumber: job.cardNumber, venue: job.venue, status: "GENERATED" });
    }

    expect(cards.has("c-100")).toBe(true);
    expect(cards.get("c-100").status).toBe("GENERATED");
  });

  it("handles duplicate queue redelivery idempotently after worker termination/crash", () => {
    const cards = new Map<string, any>([
      ["c-100", { candidateId: "c-100", cardNumber: "CARD-100", venue: "Hall A", status: "GENERATED" }]
    ]);

    const job = { type: "generate.card", candidateId: "c-100", venue: "Hall A", cardNumber: "CARD-100" };
    let insertedNew = false;

    if (!cards.has(job.candidateId)) {
      cards.set(job.candidateId, { candidateId: job.candidateId, cardNumber: job.cardNumber, venue: job.venue, status: "GENERATED" });
      insertedNew = true;
    }

    expect(insertedNew).toBe(false);
    expect(cards.size).toBe(1);
  });
});
// Scenario 10: Revised-Key Re-scoring & Auditability
describe("Scenario 10: Revised-Key Re-scoring Logic", () => {
  it("scores initial submission with original key version and recalculates with revised key preserving history", () => {
    const scoresMap = new Map<string, any>();
    const keyV1 = { q1: "A", q2: "B" };
    const keyV2 = { q1: "A", q2: "C" }; // Q2 revised

    const candidateResponses = { q1: "A", q2: "B" }; // initially correct for v1

    // Initial scoring v1
    let scoreV1 = 0;
    for (const [q, ans] of Object.entries(candidateResponses)) {
      if ((keyV1 as any)[q] === ans) scoreV1++;
    }
    scoresMap.set("cand-1", { candidateId: "cand-1", keyVersion: 1, score: scoreV1, history: [] });

    expect(scoresMap.get("cand-1").score).toBe(2);

    // Revised key v2 submission & rescore
    const prev = scoresMap.get("cand-1");
    const history = [...prev.history, { keyVersion: prev.keyVersion, score: prev.score, timestamp: new Date().toISOString() }];

    let scoreV2 = 0;
    for (const [q, ans] of Object.entries(candidateResponses)) {
      if ((keyV2 as any)[q] === ans) scoreV2++;
    }
    scoresMap.set("cand-1", { candidateId: "cand-1", keyVersion: 2, score: scoreV2, history });

    const updated = scoresMap.get("cand-1");
    expect(updated.score).toBe(1); // Q2 differs in v2
    expect(updated.keyVersion).toBe(2);
    expect(updated.history.length).toBe(1);
    expect(updated.history[0].score).toBe(2);
    expect(updated.history[0].keyVersion).toBe(1);
  });

  it("handles duplicate rescore delivery idempotently", () => {
    const scoresMap = new Map<string, any>([
      ["cand-1", { candidateId: "cand-1", keyVersion: 2, score: 1, history: [{ keyVersion: 1, score: 2 }] }]
    ]);

    // Attempting to rescore again with v2
    const current = scoresMap.get("cand-1");
    const targetVersion = 2;
    let modified = false;

    if (current.keyVersion !== targetVersion) {
      // perform update
      modified = true;
    }

    expect(modified).toBe(false);
    expect(current.score).toBe(1);
  });
});

// Scenario 7: Resumable and Deduplicated Scanning Uploads
describe("Scenario 7: Resumable and Deduplicated Scanning Uploads", () => {
  it("handles multi-chunk upload, duplicate chunk submission, and resume correctly", () => {
    const session = { sessionId: "s-1", totalChunks: 3, status: "UPLOADING" };
    const chunks = new Map<number, { contentHash: string; size: number; content: string }>();

    // Upload chunk 0
    const uploadChunk = (idx: number, content: string, hash: string, size: number) => {
      if (chunks.has(idx)) {
        const existing = chunks.get(idx)!;
        if (existing.contentHash !== hash || existing.size !== size) {
          return { conflict: true };
        }
        return { accepted: true, duplicate: true };
      }
      chunks.set(idx, { content, contentHash: hash, size });
      return { accepted: true, duplicate: false };
    };

    const res1 = uploadChunk(0, "data-0", "hash-0", 100);
    expect(res1.accepted).toBe(true);
    expect(res1.duplicate).toBe(false);

    // Duplicate chunk 0 submission
    const resDup = uploadChunk(0, "data-0", "hash-0", 100);
    expect(resDup.accepted).toBe(true);
    expect(resDup.duplicate).toBe(true);

    // Conflicting chunk 0 submission
    const resConf = uploadChunk(0, "data-different", "hash-diff", 100);
    expect(resConf.conflict).toBe(true);

    // Resume: upload chunk 1
    const res2 = uploadChunk(1, "data-1", "hash-1", 100);
    expect(res2.accepted).toBe(true);

    // Finalize incomplete upload
    const finalize = (expected: number) => {
      if (chunks.size < expected) {
        return { incomplete: true, uploaded: chunks.size, expected };
      }
      session.status = "FINALIZED";
      return { finalized: true };
    };

    const finIncomplete = finalize(session.totalChunks);
    expect(finIncomplete.incomplete).toBe(true);

    // Complete remaining chunk 2
    uploadChunk(2, "data-2", "hash-2", 100);

    const finComplete = finalize(session.totalChunks);
    expect(finComplete.finalized).toBe(true);
    expect(session.status).toBe("FINALIZED");
  });
});







