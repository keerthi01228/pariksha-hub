import { env, runWorker, withTx } from "@parikshahub/shared";

// Worker kind 2: re-scoring after a revised answer key (Scenario 10).
// Handles batch re-scoring of affected candidates when answer keys are revised.
await runWorker({
  name: "rescore-worker",
  queue: "eval.work.rescore",
  healthPort: Number(env("PORT", "3103")),
  handle: async (job, ctx) => {
    if (job.type === "rescore.exam" || job.type === "exam.rescore") {
      const examId = String(job.examId ?? "exam-1");
      const newVersion = Number(job.version ?? 2);
      const responsesMap = (job.responsesMap ?? {}) as Record<string, Record<string, string>>;

      await withTx(ctx.pool, async (tx) => {
        const keyRes = await tx.query("select answers from answer_keys where exam_id = $1 and version = $2", [examId, newVersion]);
        if (keyRes.rows.length === 0) {
          ctx.log.warn("revised answer key version not found during rescore", { examId, newVersion });
          return;
        }
        const correctAnswers = keyRes.rows[0].answers as Record<string, string>;

        for (const [candidateId, responses] of Object.entries(responsesMap)) {
          let calculatedScore = 0;
          for (const [qId, ans] of Object.entries(responses)) {
            if (correctAnswers[qId] === ans) calculatedScore += 1;
          }

          const existingRes = await tx.query("select score, key_version, history from scores where candidate_id = $1 and exam_id = $2", [candidateId, examId]);
          let history: any[] = [];
          if (existingRes.rows.length > 0) {
            const prev = existingRes.rows[0];
            if (prev.key_version === newVersion) {
              // Idempotent resume/retry check: already scored with this version
              continue;
            }
            history = prev.history ?? [];
            history.push({ keyVersion: prev.key_version, score: prev.score, timestamp: new Date().toISOString() });
          }

          await tx.query(
            "insert into scores (candidate_id, exam_id, key_version, score, history) values ($1, $2, $3, $4, $5) on conflict (candidate_id, exam_id) do update set key_version = excluded.key_version, score = excluded.score, history = excluded.history, updated_at = now()",
            [candidateId, examId, newVersion, calculatedScore, JSON.stringify(history)]
          );

          ctx.log.info("candidate rescored successfully", { candidateId, examId, newVersion, score: calculatedScore });
        }
      });
      return;
    }
    throw new Error(`unsupported job type ${job.type}`);
  },
});

