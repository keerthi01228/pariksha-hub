import { createSimulator, createRng } from "@parikshahub/shared";

// WhatsApp vendor simulator. IMPLEMENTED: accepts messages, enforces a per-second rate limit (429 above it), silently drops a
// seeded fraction (accepted but never delivered), keeps ground truth. NOT YET: delivery receipts (open question Q18); throughput and drop rate are our assumptions A-NOTIF-1 and A-NOTIF-5 (Q20).
let rng = createRng(1);
let windowStart = 0; let windowCount = 0;
// Any switch change or reset recreates the generator from the seed, so the same seed always gives the same drop pattern.
const sim = createSimulator("sim-whatsapp", { ratePerSecond: 0, dropRate: 0.002, seed: 1 }, { onControl: () => { rng = createRng(Number(sim.state.switches.seed)); windowStart = 0; windowCount = 0; } });
sim.app.post("/messages", (req, res) => {
  const { id, to } = req.body ?? {};
  if (typeof id !== "string" || typeof to !== "string") { res.status(400).json({ error: "id and to required" }); return; }
  const sw = sim.state.switches;
  const sec = Math.floor(Date.now() / 1000);
  if (sec !== windowStart) { windowStart = sec; windowCount = 0; }
  if (sw.ratePerSecond > 0 && ++windowCount > sw.ratePerSecond) { res.status(429).json({ error: "rate limit exceeded" }); return; }
  const dropped = rng() < sw.dropRate;
  sim.record({ id, to, acceptedAt: new Date().toISOString(), dropped });
  res.status(202).json({ accepted: true, messageId: id });
});
await sim.start();
