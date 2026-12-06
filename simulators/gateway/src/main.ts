import { createSimulator } from "@parikshahub/shared";

// Payment gateway simulator. IMPLEMENTED: charge (optionally idempotent by reference), status query, ledger (ground truth),
// failure switches for charge timeout and status-query behaviour, and callbacks (`/control/callback`).
const sim = createSimulator("sim-gateway", {
  chargeBehavior: "accept" as "accept" | "timeout_after_success" | "timeout_no_effect",
  statusBehavior: "from_ledger" as "from_ledger" | "not_found" | "error",
  idempotentReference: true,
  timeoutMs: 200,
});
type Charge = { kind: "charge"; reference: string; amountMinor: number; at: string };
const charges = () => sim.state.records.filter((r): r is Charge => (r as Charge).kind === "charge");

sim.app.post("/charges", async (req, res) => {
  const { reference, amountMinor } = req.body ?? {};
  if (typeof reference !== "string" || typeof amountMinor !== "number") { res.status(400).json({ error: "reference and amountMinor required" }); return; }
  const sw = sim.state.switches;
  const existing = charges().find((c) => c.reference === reference);
  if (existing && sw.idempotentReference) { res.json({ status: "SUCCESS", reference, duplicate: true }); return; }
  if (sw.chargeBehavior !== "timeout_no_effect") sim.record({ kind: "charge", reference, amountMinor, at: new Date().toISOString() } satisfies Charge);
  if (sw.chargeBehavior !== "accept") { await new Promise((r) => setTimeout(r, sw.timeoutMs)); res.status(504).json({ error: "gateway timeout" }); return; }
  res.status(201).json({ status: "SUCCESS", reference });
});
sim.app.get("/charges/:reference", (req, res) => {
  const sw = sim.state.switches;
  if (sw.statusBehavior === "error") { res.status(500).json({ error: "status unavailable" }); return; }
  const found = sw.statusBehavior === "from_ledger" && charges().some((c) => c.reference === req.params.reference);
  res.status(found ? 200 : 404).json({ status: found ? "SUCCESS" : "NOT_FOUND", reference: req.params.reference });
});
sim.app.get("/ledger", (_req, res) => { res.json(charges()); });

// Control endpoint to trigger payment webhook callbacks (Scenario 1)
sim.app.post("/control/callback", async (req, res) => {
  const { callbackUrl, payload } = req.body ?? {};
  if (typeof callbackUrl !== "string" || !payload) {
    res.status(400).json({ error: "callbackUrl and payload required" });
    return;
  }
  try {
    const response = await fetch(callbackUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.text();
    sim.record({ kind: "callback", callbackUrl, payload, status: response.status, at: new Date().toISOString() });
    res.status(200).json({ dispatched: true, status: response.status, body });
  } catch (err: any) {
    res.status(502).json({ error: "callback failed", message: err?.message });
  }
});

await sim.start();

