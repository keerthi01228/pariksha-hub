import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { createApp, listen } from "./http";
import { onShutdown } from "./lifecycle";
import { createLogger } from "./logger";
import { env, envInt } from "./config";

/** JSON file store so a simulator's switches and ground-truth records survive a restart. */
export class JsonStore<T extends object> {
  constructor(private file: string, private initial: () => T) { mkdirSync(dirname(file), { recursive: true }); }
  load(): T { return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as T) : this.initial(); }
  save(v: T) { const tmp = `${this.file}.tmp`; writeFileSync(tmp, JSON.stringify(v)); renameSync(tmp, this.file); }
}

export interface SimState<S> { switches: S; records: unknown[] }

/** Base for the five local simulators: health, persisted switches (/control/switches) and a ground-truth log. */
export function createSimulator<S extends Record<string, unknown>>(name: string, defaults: S, hooks: { onControl?: () => void } = {}) {
  const log = createLogger(name);
  const store = new JsonStore<SimState<S>>(`${env("SIM_DATA_DIR", "/tmp/parikshahub-sim")}/${name}.json`, () => ({ switches: { ...defaults }, records: [] }));
  const state = store.load();
  const persist = () => store.save(state);
  const app = createApp({ service: name });
  app.get("/control/switches", (_req, res) => { res.json(state.switches); });
  app.put("/control/switches", (req, res) => { Object.assign(state.switches, req.body); persist(); hooks.onControl?.(); res.json(state.switches); });
  app.post("/control/reset", (_req, res) => { state.switches = { ...defaults }; state.records = []; persist(); hooks.onControl?.(); res.json({ reset: true }); });
  app.get("/ground-truth", (_req, res) => { res.json(state.records); });
  const record = (r: unknown) => { state.records.push(r); persist(); };
  return {
    app, log, state, record, persist,
    async start() { const server = await listen(app, envInt("PORT", 4000), log); onShutdown(log, () => new Promise<void>((r) => server.close(() => r()))); },
  };
}
