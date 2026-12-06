import { env, runWorker, withTx } from "@parikshahub/shared";

// Worker kind 1: admit-card generation (Scenario 4).
// Processes bulk admit card generation jobs with persistence, idempotency, and crash/recovery resilience.
await runWorker({
  name: "card-worker",
  queue: "card.work.bulk",
  healthPort: Number(env("PORT", "3102")),
  handle: async (job, ctx) => {
    if (job.type === "generate.card" || job.type === "card.generate") {
      const candidateId = String(job.candidateId ?? "unknown");
      const venue = String(job.venue ?? "Main Hall");
      const cardNumber = String(job.cardNumber ?? `CARD-${candidateId}`);

      await withTx(ctx.pool, async (tx) => {
        // Idempotency check: if card already generated for this candidate, skip safely
        const existing = await tx.query("select candidate_id, card_number, status from admit_cards where candidate_id = $1", [candidateId]);
        if (existing.rows.length > 0) {
          ctx.log.info("admit card already exists, skipping duplicate processing", { candidateId });
          return;
        }

        // Insert admit card record
        await tx.query(
          "insert into admit_cards (candidate_id, card_number, venue, status) values ($1, $2, $3, $4)",
          [candidateId, cardNumber, venue, "GENERATED"]
        );
        ctx.log.info("admit card generated and persisted", { candidateId, cardNumber });
      });
      return;
    }
    throw new Error(`unsupported job type ${job.type}`);
  },
});

