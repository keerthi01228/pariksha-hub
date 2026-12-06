import { createSimulator } from "@parikshahub/shared";

// Scanning hub simulator. FOUNDATION SKELETON ONLY: health, persisted switches and ground-truth log.
// Sheet generation, chunked upload, break-and-resume and duplicate-batch behaviour are NOT implemented yet (Scenario 7).
const sim = createSimulator("sim-hub", { breakAfterChunks: 0, duplicateBatch: false, corruptEvery: 0, unreadableEvery: 0 });
await sim.start();
