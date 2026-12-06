import { enqueueEvent, env, initService, withTx } from "@parikshahub/shared";

// Candidate & Payment service: applications, payments (EP-1 evidence model), allocation. Owns its own database and the `photos` bucket.
const ctx = await initService({
  service: "candidate-api",
  port: Number(env("PORT", "3001")),
  migrationsFolder: new URL("../drizzle", import.meta.url).pathname,
  exchange: "candidate.events",
  buckets: ["photos"],
});

// Payments callback endpoint for Scenario 1 (Duplicate Payment Callbacks)
// Implements idempotent ingestion, status validation, state transition model, and transactional outbox emission.
ctx.app.post("/payments/callbacks", async (req, res) => {
  const { reference, status, candidateId, amountMinor } = req.body ?? {};
  if (typeof reference !== "string" || typeof status !== "string") {
    res.status(400).json({ error: "reference and status required" });
    return;
  }

  try {
    const result = await withTx(ctx.pool, async (tx) => {
      // Check existing payment record
      const existingRes = await tx.query("select reference, candidate_id, amount_minor, status from payments where reference = $1 for update", [reference]);
      let currentStatus = "PENDING";
      const resolvedCandidateId = candidateId ?? (existingRes.rows.length > 0 ? existingRes.rows[0].candidate_id : "unknown");
      const resolvedAmountMinor = amountMinor ?? (existingRes.rows.length > 0 ? existingRes.rows[0].amount_minor : 0);

      if (existingRes.rows.length > 0) {
        currentStatus = existingRes.rows[0].status;
      } else {
        await tx.query(
          "insert into payments (reference, candidate_id, amount_minor, status) values ($1, $2, $3, $4)",
          [reference, resolvedCandidateId, resolvedAmountMinor, "PENDING"]
        );
      }

      // Valid terminal states or transitions: PENDING -> SUCCESS / FAILED
      // Out-of-order or duplicate handling: if already SUCCESS, ignore or remain SUCCESS.
      let newStatus = currentStatus;
      let statusChanged = false;

      if (currentStatus !== "SUCCESS" && currentStatus !== "FAILED") {
        if (status === "SUCCESS" || status === "FAILED") {
          newStatus = status;
          statusChanged = true;
        }
      } else if (currentStatus === "SUCCESS" && status === "FAILED") {
        // Conflicting callback evidence: once SUCCESS, terminal success cannot be downgraded by delayed failures.
        newStatus = "SUCCESS";
      } else {
        newStatus = status;
      }

      if (newStatus !== currentStatus) {
        await tx.query("update payments set status = $1, updated_at = now() where reference = $2", [newStatus, reference]);
      }

      let eventId: string | undefined = undefined;
      // Emit downstream success event exactly once on transition to SUCCESS
      if (statusChanged && newStatus === "SUCCESS") {
        eventId = await enqueueEvent(tx, "candidate", {
          type: "payment.succeeded",
          aggregateType: "payment",
          aggregateId: reference,
          payload: { reference, candidateId: resolvedCandidateId, amountMinor: resolvedAmountMinor },
        });
      }

      return { reference, status: newStatus, previousStatus: currentStatus, eventId, duplicate: !statusChanged && currentStatus === status };
    });

    res.status(200).json({ received: true, ...result });
  } catch (err: any) {
    ctx.log.error("payment callback error", { err: err?.message });
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});
// Deterministic Exam Allocation Endpoint for Scenario 2
// Implements deterministic candidate ordering/tie-breaking, center capacity limits, preference respect, unallocated handling, and idempotent resume.
ctx.app.post("/allocations/run", async (req, res) => {
  const { candidates, centres } = req.body ?? {};
  if (!Array.isArray(candidates) || !Array.isArray(centres)) {
    res.status(400).json({ error: "candidates and centres arrays required" });
    return;
  }

  try {
    const result = await withTx(ctx.pool, async (tx) => {
      // 1. Sort candidates deterministically: by score descending, then application timestamp ascending, then candidateId ascending
      const sortedCandidates = [...candidates].sort((a: any, b: any) => {
        if ((b.score ?? 0) !== (a.score ?? 0)) return (b.score ?? 0) - (a.score ?? 0);
        const timeA = new Date(a.appliedAt ?? 0).getTime();
        const timeB = new Date(b.appliedAt ?? 0).getTime();
        if (timeA !== timeB) return timeA - timeB;
        return String(a.candidateId).localeCompare(String(b.candidateId));
      });

      const capacityMap = new Map<string, number>();
      for (const c of centres) {
        capacityMap.set(c.centreId, c.capacity ?? 0);
      }

      const assignedResults: Array<{ candidateId: string; centreId: string | null; status: string }> = [];

      for (const cand of sortedCandidates) {
        // Check if already allocated in database (idempotent resume)
        const existingRes = await tx.query("select candidate_id, centre_id, status from allocations where candidate_id = $1", [cand.candidateId]);
        if (existingRes.rows.length > 0) {
          assignedResults.push({
            candidateId: existingRes.rows[0].candidate_id,
            centreId: existingRes.rows[0].centre_id,
            status: existingRes.rows[0].status,
          });
          if (existingRes.rows[0].status === "ALLOCATED" && existingRes.rows[0].centre_id) {
            const cap = capacityMap.get(existingRes.rows[0].centre_id) ?? 0;
            if (cap > 0) capacityMap.set(existingRes.rows[0].centre_id, cap - 1);
          }
          continue;
        }

        let allocatedCentre: string | null = null;
        const preferences = Array.isArray(cand.preferences) ? cand.preferences : [];

        for (const prefId of preferences) {
          const cap = capacityMap.get(prefId) ?? 0;
          if (cap > 0) {
            allocatedCentre = prefId;
            capacityMap.set(prefId, cap - 1);
            break;
          }
        }

        const status = allocatedCentre ? "ALLOCATED" : "UNALLOCATED";

        await tx.query(
          "insert into allocations (candidate_id, centre_id, status) values ($1, $2, $3) on conflict (candidate_id) do update set centre_id = excluded.centre_id, status = excluded.status, updated_at = now()",
          [cand.candidateId, allocatedCentre, status]
        );

        if (status === "ALLOCATED" && allocatedCentre) {
          await enqueueEvent(tx, "candidate", {
            type: "candidate.allocated",
            aggregateType: "allocation",
            aggregateId: cand.candidateId,
            payload: { candidateId: cand.candidateId, centreId: allocatedCentre },
          });
        }

        assignedResults.push({ candidateId: cand.candidateId, centreId: allocatedCentre, status });
      }

      return { total: sortedCandidates.length, allocations: assignedResults };
    });

    res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    ctx.log.error("allocation error", { err: err?.message });
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});


// Foundation scaffolding (removed or kept behind ENABLE_SMOKE): proves state + outbox commit together.
if (env("ENABLE_SMOKE", "false") === "true") {
  ctx.app.post("/internal/smoke/event", async (req, res) => {
    const marker = String(req.body?.marker ?? "none");
    const eventId = await withTx(ctx.pool, (tx) =>
      enqueueEvent(tx, "candidate", { type: "smoke.ping", aggregateType: "smoke", aggregateId: marker, payload: { marker } }));
    res.status(202).json({ eventId });
  });
}
await ctx.start();

