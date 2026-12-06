# ParikshaHub Foundation

A resilient, event-driven, multi-service backend architecture designed for large-scale examination operations.

## Architecture Overview

ParikshaHub is structured as a decoupled multi-service system with strict database separation (each microservice connects exclusively to its own PostgreSQL database via dedicated database roles). It features transactional outbox and durable inbox patterns for reliable at-least-once messaging over RabbitMQ, distributed tracing, Redis caching, SeaweedFS object storage, and dedicated worker processes.

### Core Components

1. **Services (`services/*`)**:
   - **`candidate`**: Candidate registration, profile management, applications, payment integration, and exam allocation.
   - **`examops`**: Admit card generation, OMR/OCR scan ingestion, and attendance tracking.
   - **`evaluation`**: Question paper key management, scoring engine, normalisation, result lookups, and score revisions.
   - *Database Isolation*: Each service maintains its own PostgreSQL database and runs independent Drizzle ORM migrations on startup.

2. **Workers (`packages/shared/src/worker.ts`, services workers)**:
   - **`card-worker`**: Bulk asynchronous admit card generation queue (`card.work.bulk`).
   - **`rescore-worker`**: Re-scoring queue for revised answer keys (`eval.work.rescore`).
   - Features manual message acknowledgment, automatic retries with exponential back-off, and Dead Letter Queues (DLQ).

3. **Simulators (`simulators/*`)**:
   - **`gateway`**: Payment gateway simulator supporting idempotent reference checks and simulated timeout/failure states.
   - **`sms`**: SMS vendor simulator with per-second rate limiting (HTTP 429), seeded message drops, and ground truth logging.
   - **`whatsapp`**: WhatsApp vendor simulator with rate limiting, seeded drops, and ground truth logging.
   - **`dept`**: Department endpoint simulator with signature header recording, artificial latency, and downtime switches (HTTP 503).
   - **`hub`**: Scanning hub simulator with persisted switches and ground-truth log.

4. **Infrastructure**:
   - PostgreSQL 16 (Independent databases + `oracle_ro` test oracle role)
   - Redis 7 (Caching, rate-limiting, and ephemeral state)
   - RabbitMQ 4 (Quorum queues, reliable messaging exchange)
   - SeaweedFS S3 (Object storage for documents, scans, and assets)

---

## Getting Started

### Prerequisites
- Docker & Docker Compose (or container runtime)
- Node.js 22+ & npm

### Quick Start (One Command)
Start all infrastructure services, microservices, workers, and simulators:
```bash
docker compose up --build -d --wait
```

- **Stop / Restart**: `docker compose down` / `docker compose restart <service-name>`
- **Wipe All Data**: `docker compose down -v`
- **Management UI**: RabbitMQ Management Console available at [http://localhost:15672](http://localhost:15672) (`guest` / `guest`).

---

## Verification & Testing

### Run Smoke Tests
Verify end-to-end connectivity, service isolation, health checks, event relay chains, worker task queues, and external simulators:
```bash
docker compose --profile tools run --rm smoke
```

### Run Unit Tests
Execute the test suite (Vitest):
```bash
npm test
```

### Type Checking
Validate TypeScript types across the entire monorepo:
```bash
npm run typecheck
```

---

## Scaling & Operations

### Scaling Workers
Scale the admit card generation worker horizontally across multiple instances:
```bash
docker compose up -d --scale card-worker=3
```

### Simulating Failures & Fault Injection
Kill a running worker instantly to test crash resilience and at-least-once message redelivery:
```bash
docker compose kill card-worker
```

---

## Assessment Deliverables & Runbook

### 1. Solution & Design Document
- **Architecture**: Multi-service microservices (`candidate`, `examops`, `evaluation`) with strict database isolation (each service connects exclusively to its own PostgreSQL database via dedicated database roles).
- **Messaging & Reliability**: Transactional outbox pattern (`outbox_events`) combined with polling relay publishing to RabbitMQ quorum queues, ensuring at-least-once delivery with durable consumer inboxes (`inbox_events`).
- **Scenarios Addressed**:
  - **Scenario 1**: Duplicate Payment Callbacks (idempotent ingestion, terminal status protection, transactional success outbox event).
  - **Scenario 2**: Deterministic Allocation (sorting by score descending, application timestamp, candidate ID tie-breaking, center capacity limits, explicit unallocated state).
  - **Scenario 4**: Worker-Killed Admit-Card Generation & Recovery (idempotent card generation workers, crash resilience, quorum queue retry with back-off and DLQ).
  - **Scenario 7**: Resumable & Deduplicated Scanning Uploads (chunked S3 storage, chunk hash validation, conflict rejection on mismatched chunks, session finalization).
  - **Scenario 10**: Revised-Key Re-scoring (versioned answer keys, audit history preservation, batch rescore execution, idempotent retry/resume).

### 2. Interface Documentation (API & Event Contracts)
- **Candidate Service (`3001`)**:
  - `POST /payments/callbacks`: Ingests payment gateway webhook notifications.
  - `POST /allocations/run`: Executes deterministic exam seat allocation.
- **ExamOps Service (`3002`)**:
  - `POST /scans/sessions/:sessionId/chunks/:chunkIndex`: Uploads individual OMR/OCR scan chunks.
  - `POST /scans/sessions/:sessionId/finalize`: Finalizes scan upload session and emits `scan.session.finalized` event.
- **Evaluation Service (`3003`)**:
  - `POST /exams/:examId/keys`: Publishes versioned answer keys.
  - `POST /exams/:examId/score`: Scores candidate responses against a specific key version.

### 3. Operations Runbook
- **Startup**: `docker compose up --build -d --wait`
- **Verification**: `docker compose --profile tools run --rm smoke`
- **Unit Testing**: `npm test`
- **Type Checking**: `npm run typecheck`
- **Worker Scaling**: `docker compose up -d --scale card-worker=3`
- **Fault Injection / Crash Test**: `docker compose kill card-worker`

### 4. Walkthrough Script (3-Minute Video Guide)
1. **0:00 - 0:45**: Architecture introduction, strict database isolation, and one-command startup (`docker compose up --build -d --wait`).
2. **0:45 - 1:30**: Demonstrating Scenario 1 (payment callbacks with idempotency) and Scenario 2 (deterministic allocation with tie-breaking and capacity limits).
3. **1:30 - 2:15**: Demonstrating Scenario 4 (worker crash resilience and redelivery) and Scenario 7 (resumable multi-chunk scanning uploads with S3 and deduplication).
4. **2:15 - 3:00**: Demonstrating Scenario 10 (versioned answer key re-scoring and audit history) and running test suites (`npm test`).


