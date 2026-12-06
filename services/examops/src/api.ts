import { enqueueEvent, env, initService, withTx } from "@parikshahub/shared";

// Exam Operations service: admit cards, scan ingestion, attendance. Owns its own database and the `cards` and `sheets` buckets.
const ctx = await initService({
  service: "examops-api",
  port: Number(env("PORT", "3002")),
  migrationsFolder: new URL("../drizzle", import.meta.url).pathname,
  exchange: "examops.events",
  buckets: ["cards", "sheets"],
  topology: {
    exchanges: ["candidate.events"],
    queues: [{ name: "examops.in.candidate", bind: [{ exchange: "candidate.events", routingKey: "smoke.#" }] }],
  },
  consumers: [{
    queue: "examops.in.candidate", group: "examops",
    // Inbox row and this state change commit in one transaction; the reply event goes through this service's own outbox.
    handle: async (tx, e) => {
      if (e.type === "smoke.ping") await enqueueEvent(tx, "examops", { type: "smoke.pong", aggregateType: "smoke", aggregateId: e.aggregateId, causationId: e.eventId, payload: e.payload });
    },
  }],
});

// Scanning upload endpoints for Scenario 7 (Resumable and Deduplicated Scanning Uploads)
// Handles chunked uploads, validation, idempotent chunk deduplication, conflict checking, resume, and finalization.
ctx.app.post("/scans/sessions/:sessionId/chunks/:chunkIndex", async (req, res) => {
  const { sessionId, chunkIndex } = req.params;
  const idx = Number(chunkIndex);
  const { content, size, contentHash } = req.body ?? {};

  if (typeof content !== "string" || typeof size !== "number" || typeof contentHash !== "string") {
    res.status(400).json({ error: "content, size, and contentHash required" });
    return;
  }

  try {
    const result = await withTx(ctx.pool, async (tx) => {
      // Ensure session exists or create pending session
      const sessionRes = await tx.query("select session_id, total_chunks, status from scan_sessions where session_id = $1 for update", [sessionId]);
      if (sessionRes.rows.length === 0) {
        await tx.query("insert into scan_sessions (session_id, total_chunks, status) values ($1, $2, $3)", [sessionId, 2, "UPLOADING"]);
      } else if (sessionRes.rows[0].status === "FINALIZED") {
        return { status: "FINALIZED", message: "session already finalized" };
      }

      // Check existing chunk
      const chunkRes = await tx.query("select chunk_index, content_hash, size from scan_chunks where session_id = $1 and chunk_index = $2", [sessionId, idx]);
      if (chunkRes.rows.length > 0) {
        const existing = chunkRes.rows[0];
        if (existing.content_hash !== contentHash || existing.size !== size) {
          return { conflict: true, error: "conflicting content for already accepted chunk" };
        }
        return { accepted: true, duplicate: true, chunkIndex: idx };
      }

      // Insert new chunk
      await tx.query(
        "insert into scan_chunks (session_id, chunk_index, content_hash, size) values ($1, $2, $3, $4)",
        [sessionId, idx, contentHash, size]
      );

      // Also store chunk data in S3 bucket 'sheets'
      await ctx.s3.send(new (await import("@aws-sdk/client-s3")).PutObjectCommand({
        Bucket: "sheets",
        Key: `scans/${sessionId}/chunk-${idx}`,
        Body: content,
      }));

      return { accepted: true, duplicate: false, chunkIndex: idx };
    });

    if (result.conflict) {
      res.status(409).json(result);
      return;
    }
    res.status(200).json(result);
  } catch (err: any) {
    ctx.log.error("chunk upload error", { err: err?.message });
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});

ctx.app.post("/scans/sessions/:sessionId/finalize", async (req, res) => {
  const { sessionId } = req.params;
  const { totalChunks } = req.body ?? {};

  try {
    const result = await withTx(ctx.pool, async (tx) => {
      const sessionRes = await tx.query("select session_id, total_chunks, status from scan_sessions where session_id = $1 for update", [sessionId]);
      if (sessionRes.rows.length === 0) {
        return { error: "session not found" };
      }

      const session = sessionRes.rows[0];
      if (session.status === "FINALIZED") {
        return { finalized: true, duplicate: true, message: "already finalized" };
      }

      const expectedChunks = totalChunks ?? session.total_chunks;
      const chunksRes = await tx.query("select count(*) as count from scan_chunks where session_id = $1", [sessionId]);
      const uploadedCount = Number(chunksRes.rows[0].count);

      if (uploadedCount < expectedChunks) {
        return { incomplete: true, uploadedCount, expectedChunks };
      }

      await tx.query("update scan_sessions set status = 'FINALIZED', updated_at = now() where session_id = $1", [sessionId]);

      const eventId = await enqueueEvent(tx, "examops", {
        type: "scan.session.finalized",
        aggregateType: "scan_session",
        aggregateId: sessionId,
        payload: { sessionId, totalChunks: uploadedCount },
      });

      return { finalized: true, duplicate: false, sessionId, eventId };
    });

    if (result.error) {
      res.status(404).json(result);
      return;
    }
    if (result.incomplete) {
      res.status(400).json(result);
      return;
    }
    res.status(200).json(result);
  } catch (err: any) {
    ctx.log.error("finalize error", { err: err?.message });
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});

await ctx.start();

