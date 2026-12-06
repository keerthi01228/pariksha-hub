import { createSimulator } from "@parikshahub/shared";

// Department endpoint simulator. IMPLEMENTED: accepts signed notifications, records signature header and body,
// "down" switch (503) and an artificial delay. NOT YET: signature verification and acknowledgement protocol (Q7).
const sim = createSimulator("sim-dept", { down: false, delayMs: 0 });
sim.app.post("/notifications", async (req, res) => {
  const sw = sim.state.switches;
  if (sw.delayMs > 0) await new Promise((r) => setTimeout(r, sw.delayMs));
  if (sw.down) { res.status(503).json({ error: "department endpoint down" }); return; }
  sim.record({ receivedAt: new Date().toISOString(), signature: req.header("x-signature") ?? null, body: req.body });
  res.status(202).json({ accepted: true });
});
await sim.start();
