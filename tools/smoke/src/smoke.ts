import { CompleteMultipartUploadCommand, CreateMultipartUploadCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, UploadPartCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import amqplib from "amqplib";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createRedis, createS3, env, sleep } from "@parikshahub/shared";

// Foundation smoke test: checks real connectivity and the foundation wiring. It does NOT test any business scenario.
const H = env("SMOKE_HOST", "localhost");
const results: Array<{ name: string; ok: boolean; detail: string }> = [];
async function check(name: string, fn: () => Promise<string | void>) {
  try { results.push({ name, ok: true, detail: String((await fn()) ?? "") }); }
  catch (e) { results.push({ name, ok: false, detail: String(e instanceof Error ? e.message : e).slice(0, 200) }); }
}
const url = (svc: string) => env(`SMOKE_${svc.toUpperCase()}_DB_URL`);
const q = async (svc: string, sql: string, params: unknown[] = []) => {
  const c = new pg.Client({ connectionString: url(svc) }); await c.connect();
  try { return (await c.query(sql, params)).rows; } finally { await c.end(); }
};
async function waitFor<T>(fn: () => Promise<T | undefined | false>, what: string, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v as T; await sleep(250); }
  throw new Error(`timed out waiting for ${what}`);
}
const ports = {
  services: { "candidate-api": 3001, "examops-api": 3002, "evaluation-api": 3003 },
  workers: { "card-worker": 3102, "rescore-worker": 3103 },
  simulators: { "sim-gateway": 4001, "sim-sms": 4002, "sim-whatsapp": 4003, "sim-hub": 4004, "sim-dept": 4005 },
} as Record<string, Record<string, number>>;
// Inside the compose network each component is reachable by its service name; natively everything is on localhost.
const hostFor = (name: string) => (process.env.SMOKE_HOST_BY_NAME === "true" ? name : H);

// 1-2. PostgreSQL per service, migrations applied, isolation between services
for (const svc of ["candidate", "examops", "evaluation"]) {
  await check(`postgres: ${svc} role -> own database, migrations applied`, async () => {
    const t = await q(svc, "select table_name from information_schema.tables where table_schema='public' and table_name in ('outbox_events','inbox_events') order by 1");
    if (t.length !== 2) throw new Error(`expected outbox_events+inbox_events, found ${t.length}`);
    return "outbox_events, inbox_events present";
  });
}
await check("postgres: candidate role CANNOT connect to examops database", async () => {
  const c = new pg.Client({ connectionString: url("candidate").replace(/\/candidate_db$/, "/examops_db") });
  try { await c.connect(); await c.end(); } catch (e) { return `refused as expected (${String(e).slice(0, 60)})`; }
  throw new Error("cross-service database connection was allowed");
});
// 3. Redis
const redis = createRedis(env("SMOKE_REDIS_URL"));
await check("redis: ping", async () => { const r = await redis.ping(); if (r !== "PONG") throw new Error(r); return r; });
// 4. Broker: connectivity + quorum queues declared by services/workers
const conn = await amqplib.connect(env("SMOKE_AMQP_URL")); const ch = await conn.createConfirmChannel();
for (const queue of ["examops.in.candidate", "evaluation.in.examops", "card.work.bulk", "eval.work.rescore"]) {
  await check(`broker: queue ${queue} exists (+ .dlq)`, async () => { await ch.checkQueue(queue); await ch.checkQueue(`${queue}.dlq`); return "ok"; });
}
// 5. Object store: put/get/head, presigned GET, multipart (needed later for resumable uploads)
const s3 = createS3({ endpoint: env("SMOKE_S3_ENDPOINT"), accessKey: env("S3_ACCESS_KEY"), secretKey: env("S3_SECRET_KEY") });
await check("objectstore: bucket owned by each service exists", async () => {
  const { HeadBucketCommand } = await import("@aws-sdk/client-s3");
  for (const b of ["photos", "cards", "sheets", "result-exports"]) await s3.send(new HeadBucketCommand({ Bucket: b }));
  return "photos, cards, sheets, result-exports";
});
await check("objectstore: put/get/head + presigned GET", async () => {
  const key = `smoke/${randomUUID()}.txt`;
  await s3.send(new PutObjectCommand({ Bucket: "sheets", Key: key, Body: "hello" }));
  const head = await s3.send(new HeadObjectCommand({ Bucket: "sheets", Key: key }));
  const got = await (await s3.send(new GetObjectCommand({ Bucket: "sheets", Key: key }))).Body!.transformToString();
  const signed = await getSignedUrl(s3, new GetObjectCommand({ Bucket: "sheets", Key: key }), { expiresIn: 60 });
  const viaUrl = await (await fetch(signed)).text();
  if (got !== "hello" || viaUrl !== "hello") throw new Error("content mismatch");
  return `size=${head.ContentLength}, presigned ok`;
});
await check("objectstore: multipart upload (2 parts)", async () => {
  const key = `smoke/${randomUUID()}.bin`;
  const { UploadId } = await s3.send(new CreateMultipartUploadCommand({ Bucket: "sheets", Key: key }));
  const p1 = Buffer.alloc(5 * 1024 * 1024, 1), p2 = Buffer.alloc(1024, 2);
  const a = await s3.send(new UploadPartCommand({ Bucket: "sheets", Key: key, UploadId, PartNumber: 1, Body: p1 }));
  const b = await s3.send(new UploadPartCommand({ Bucket: "sheets", Key: key, UploadId, PartNumber: 2, Body: p2 }));
  await s3.send(new CompleteMultipartUploadCommand({ Bucket: "sheets", Key: key, UploadId, MultipartUpload: { Parts: [{ PartNumber: 1, ETag: a.ETag }, { PartNumber: 2, ETag: b.ETag }] } }));
  const head = await s3.send(new HeadObjectCommand({ Bucket: "sheets", Key: key }));
  if (head.ContentLength !== p1.length + p2.length) throw new Error(`size ${head.ContentLength}`);
  return `assembled ${head.ContentLength} bytes`;
});
// 6. Health of every service, worker and simulator
for (const [group, items] of Object.entries(ports)) for (const [name, port] of Object.entries(items)) {
  await check(`health: ${group} ${name} (live+ready)`, async () => {
    const base = `http://${hostFor(name)}:${port}`;
    const live = await fetch(`${base}/health/live`); if (!live.ok) throw new Error(`live ${live.status}`);
    const ready = await fetch(`${base}/health/ready`); if (!ready.ok) throw new Error(`ready ${ready.status} ${await ready.text()}`);
    return "ok";
  });
}
// 7. Cross-service event chain: candidate -> examops -> evaluation, plus duplicate delivery
const marker = `m-${randomUUID()}`;
await check("events: candidate outbox -> examops inbox/outbox -> evaluation inbox", async () => {
  const r = await fetch(`http://${hostFor("candidate-api")}:3001/internal/smoke/event`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ marker }) });
  if (r.status !== 202) throw new Error(`status ${r.status}`);
  const { eventId } = (await r.json()) as { eventId: string };
  // Wait for THIS run's pong in examops' outbox, then for that exact event in evaluation's inbox (state from earlier runs must not satisfy the check).
  const pong = await waitFor(async () => { const r = await q("examops", "select event_id, causation_id from outbox_events where aggregate_id=$1 and type='smoke.pong'", [marker]); return r.length ? r : undefined; }, "examops pong");
  if (pong.length !== 1 || pong[0].causation_id !== eventId) throw new Error("pong not linked to ping");
  await waitFor(async () => (await q("evaluation", "select 1 from inbox_events where consumer_group='evaluation' and event_id=$1", [pong[0].event_id])).length > 0, "evaluation inbox for this pong");
  return `ping ${eventId.slice(0, 8)} -> pong ${String(pong[0].event_id).slice(0, 8)}`;
});
await check("events: duplicate delivery of one eventId has ONE effect (inbox)", async () => {
  const eventId = randomUUID(); const dupMarker = `dup-${randomUUID()}`;
  const env1 = { eventId, type: "smoke.ping", schemaVersion: 1, producer: "smoke", aggregateType: "smoke", aggregateId: dupMarker, aggregateSeq: 1, occurredAt: new Date().toISOString(), traceId: "0".repeat(32), payload: { marker: dupMarker } };
  for (let i = 0; i < 3; i++) ch.publish("candidate.events", "smoke.ping", Buffer.from(JSON.stringify(env1)), { persistent: true });
  await ch.waitForConfirms();
  await waitFor(async () => (await q("examops", "select 1 from outbox_events where aggregate_id=$1", [dupMarker])).length > 0, "first effect");
  await sleep(1500);
  const inbox = await q("examops", "select 1 from inbox_events where event_id=$1", [eventId]);
  const outbox = await q("examops", "select 1 from outbox_events where aggregate_id=$1", [dupMarker]);
  if (inbox.length !== 1 || outbox.length !== 1) throw new Error(`inbox=${inbox.length} outbox=${outbox.length}`);
  return "3 deliveries -> inbox=1, outbox=1";
});
// 8. Workers consume their own queues; failing jobs retry then reach the dead-letter queue
for (const [worker, queue] of [["card-worker", "card.work.bulk"], ["rescore-worker", "eval.work.rescore"]]) {
  await check(`worker: ${worker} consumes ${queue}`, async () => {
    await redis.del(`smoke:worker:${worker}`);
    ch.sendToQueue(queue, Buffer.from(JSON.stringify({ type: "smoke.ping" })), { persistent: true }); await ch.waitForConfirms();
    await waitFor(async () => (await redis.get(`smoke:worker:${worker}`)) === "1", "worker to handle ping");
    return "job handled once";
  });
}
await check("worker: failing job is retried, then dead-lettered", async () => {
  const before = (await ch.checkQueue("card.work.bulk.dlq")).messageCount;
  ch.sendToQueue("card.work.bulk", Buffer.from(JSON.stringify({ type: "smoke.fail" })), { persistent: true }); await ch.waitForConfirms();
  await waitFor(async () => (await ch.checkQueue("card.work.bulk.dlq")).messageCount > before, "dead letter", 20000);
  return "reached card.work.bulk.dlq";
});
// 9. Simulators: the behaviours implemented so far
await check("sim-gateway: idempotent charge + status query + ledger", async () => {
  const b = `http://${hostFor("sim-gateway")}:4001`; const ref = `r-${randomUUID()}`;
  const post = () => fetch(`${b}/charges`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reference: ref, amountMinor: 50000 }) });
  await post(); await post();
  const ledger = (await (await fetch(`${b}/ledger`)).json()) as Array<{ reference: string }>;
  const status = await fetch(`${b}/charges/${ref}`);
  if (ledger.filter((c) => c.reference === ref).length !== 1 || status.status !== 200) throw new Error("not idempotent");
  return "one ledger entry for two identical charges";
});
await check("sim-sms: seeded drops are repeatable and rate limit returns 429", async () => {
  const b = `http://${hostFor("sim-sms")}:4002`;
  const run = async (seed: number) => {
    await fetch(`${b}/control/reset`, { method: "POST" });
    await fetch(`${b}/control/switches`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ seed, dropRate: 0.5, ratePerSecond: 0 }) });
    for (let i = 0; i < 40; i++) await fetch(`${b}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: `m${i}`, to: "x" }) });
    return ((await (await fetch(`${b}/ground-truth`)).json()) as Array<{ dropped: boolean }>).map((r) => (r.dropped ? 1 : 0)).join("");
  };
  const a1 = await run(7), a2 = await run(7);
  if (a1 !== a2 || !a1.includes("1") || !a1.includes("0")) throw new Error("drops not repeatable");
  await fetch(`${b}/control/reset`, { method: "POST" });
  await fetch(`${b}/control/switches`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ratePerSecond: 5, dropRate: 0 }) });
  const codes: number[] = [];
  for (let i = 0; i < 12; i++) codes.push((await fetch(`${b}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: `r${i}`, to: "x" }) })).status);
  await fetch(`${b}/control/reset`, { method: "POST" });
  if (!codes.includes(429)) throw new Error(`no 429 in ${codes}`);
  return "same seed -> same drop pattern; 429 above limit";
});
await check("sim-dept: 'down' switch returns 503, then recovers", async () => {
  const b = `http://${hostFor("sim-dept")}:4005`; const put = (down: boolean) => fetch(`${b}/control/switches`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ down }) });
  const post = () => fetch(`${b}/notifications`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ n: 1 }) });
  await put(true); const down = (await post()).status; await put(false); const up = (await post()).status;
  if (down !== 503 || up !== 202) throw new Error(`down=${down} up=${up}`);
  return "503 while down, 202 after";
});

await conn.close(); redis.disconnect();
const width = Math.max(...results.map((r) => r.name.length));
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(width)}  ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
