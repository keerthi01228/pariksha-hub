import { enqueueEvent, env, initService, withTx } from "@parikshahub/shared";

// Evaluation service: keys, scoring, normalisation, revisions, result lookups. Owns its own database and the `result-exports` bucket.
const ctx = await initService({
  service: "evaluation-api",
  port: Number(env("PORT", "3003")),
  migrationsFolder: new URL("../drizzle", import.meta.url).pathname,
  exchange: "evaluation.events",
  buckets: ["result-exports"],
  topology: {
    exchanges: ["examops.events"],
    queues: [{ name: "evaluation.in.examops", bind: [{ exchange: "examops.events", routingKey: "smoke.#" }] }],
  },
  consumers: [{ queue: "evaluation.in.examops", group: "evaluation", handle: async () => { /* foundation: inbox row only */ } }],
});

// Evaluation service endpoints for Scenario 10 (Revised-Key Re-scoring)
// Manages versioned answer keys, scoring submissions, key revisions, and score recalculations.
ctx.app.post("/exams/:examId/keys", async (req, res) => {
  const { examId } = req.params;
  const { version, answers } = req.body ?? {};

  if (typeof version !== "number" || !answers) {
    res.status(400).json({ error: "version number and answers required" });
    return;
  }

  try {
    const result = await withTx(ctx.pool, async (tx) => {
      // Insert or update versioned answer key
      await tx.query(
        "insert into answer_keys (exam_id, version, answers) values ($1, $2, $3) on conflict (exam_id, version) do update set answers = excluded.answers, updated_at = now()",
        [examId, version, JSON.stringify(answers)]
      );

      const eventId = await enqueueEvent(tx, "evaluation", {
        type: "answer.key.published",
        aggregateType: "answer_key",
        aggregateId: `${examId}-v${version}`,
        payload: { examId, version, answers },
      });

      return { published: true, examId, version, eventId };
    });

    res.status(201).json(result);
  } catch (err: any) {
    ctx.log.error("publish key error", { err: err?.message });
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});

ctx.app.post("/exams/:examId/score", async (req, res) => {
  const { examId } = req.params;
  const { candidateId, responses, keyVersion } = req.body ?? {};

  if (typeof candidateId !== "string" || !responses || typeof keyVersion !== "number") {
    res.status(400).json({ error: "candidateId, responses, and keyVersion required" });
    return;
  }

  try {
    const result = await withTx(ctx.pool, async (tx) => {
      const keyRes = await tx.query("select answers from answer_keys where exam_id = $1 and version = $2", [examId, keyVersion]);
      if (keyRes.rows.length === 0) {
        return { error: "answer key version not found" };
      }

      const correctAnswers = keyRes.rows[0].answers as Record<string, string>;
      let calculatedScore = 0;
      for (const [qId, ans] of Object.entries(responses as Record<string, string>)) {
        if (correctAnswers[qId] === ans) calculatedScore += 1;
      }

      const existingScoreRes = await tx.query("select score, key_version, history from scores where candidate_id = $1 and exam_id = $2", [candidateId, examId]);
      let history: any[] = [];
      if (existingScoreRes.rows.length > 0) {
        const prev = existingScoreRes.rows[0];
        history = prev.history ?? [];
        history.push({ keyVersion: prev.key_version, score: prev.score, timestamp: new Date().toISOString() });
      }

      await tx.query(
        "insert into scores (candidate_id, exam_id, key_version, score, history) values ($1, $2, $3, $4, $5) on conflict (candidate_id, exam_id) do update set key_version = excluded.key_version, score = excluded.score, history = excluded.history, updated_at = now()",
        [candidateId, examId, keyVersion, calculatedScore, JSON.stringify(history)]
      );

      const eventId = await enqueueEvent(tx, "evaluation", {
        type: "candidate.scored",
        aggregateType: "score",
        aggregateId: `${candidateId}-${examId}`,
        payload: { candidateId, examId, keyVersion, score: calculatedScore },
      });

      return { candidateId, examId, keyVersion, score: calculatedScore, eventId };
    });

    if (result.error) {
      res.status(404).json(result);
      return;
    }
    res.status(200).json(result);
  } catch (err: any) {
    ctx.log.error("scoring error", { err: err?.message });
    res.status(500).json({ error: "internal error", message: err?.message });
  }
});

await ctx.start();
