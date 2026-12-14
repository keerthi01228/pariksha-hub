// Tables owned by this service. Foundation: only the shared outbox/inbox tables.
// Domain tables are added per scenario in later sessions; each service has its OWN database and migrations.
export { outboxEvents, inboxEvents, users, sessions, institutions, auditLogs } from "@parikshahub/shared/src/schema";
