# Implementation notes (short)

## Scope change
Assessment update (reported by the candidate by email): public deployment and live URL are no longer required; run locally and record a walkthrough. Everything else is unchanged. Still to confirm with the assessors: whether the form's live-URL field and the "deployed setup" part of the operations document are waived.

## Grouping (reversible assumption, differs from Part 5's 8 services)
Three services, each its own process, database and role (a role cannot connect to another service's database):
- **candidate**: applications, payments (EP-1 subset), allocation. **examops**: admit cards, scan ingestion, attendance. **evaluation**: keys, scoring, normalisation, revisions, result lookups.
Part 5's split (PAY/ALLOC/CARD/READ/NOTIF as separate services) stays the longer-term design. Consequence: result lookups live in `evaluation`, so "lookups survive scoring services stopped" holds only when workers (not `evaluation-api`) are stopped.

## Decisions taken
- Broker: RabbitMQ with quorum queues (Part 5's recommendation; Kafka was not proposed). Retry = republish with attempt counter and back-off, then `<queue>.dlq`.
- ORM: Drizzle (Part 5 conditional). Verified here: SQL migrations via drizzle-kit, a partial index, migrator on start.
- Object store: SeaweedFS (MinIO CE is in maintenance mode). Verified here: bucket creation, put/get/head, presigned GET, multipart upload.
- Outbox relay runs inside each API process (not a separate container). Workers read only their own service's database.
- Test oracle: read-only role `oracle_ro` exists for the later scenario runner (non-production, not a service).

## Known gaps
Controllable clock, scenario runner, `/control` endpoints on simulators for callbacks and chunked uploads, domain tables. Docker Compose itself has not been executed in the authoring environment (no Docker available); only the native equivalent has.
