CREATE TABLE "inbox_events" (
	"consumer_group" text NOT NULL,
	"event_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_events_consumer_group_event_id_pk" PRIMARY KEY("consumer_group","event_id")
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"producer" text NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" text NOT NULL,
	"aggregate_seq" integer DEFAULT 1 NOT NULL,
	"trace_id" text NOT NULL,
	"causation_id" uuid,
	"routing_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	CONSTRAINT "outbox_events_event_id_unique" UNIQUE("event_id")
);
CREATE TABLE "scan_sessions" (
	"session_id" text PRIMARY KEY NOT NULL,
	"total_chunks" integer NOT NULL,
	"status" text NOT NULL,
	"checksum" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scan_chunks" (
	"session_id" text NOT NULL,
	"chunk_index" integer NOT NULL,
	"content_hash" text NOT NULL,
	"size" integer NOT NULL,
	CONSTRAINT "scan_chunks_session_id_chunk_index_pk" PRIMARY KEY("session_id","chunk_index")
);
--> statement-breakpoint
CREATE TABLE "admit_cards" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"card_number" text NOT NULL,
	"venue" text NOT NULL,
	"status" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
--> statement-breakpoint
CREATE INDEX "outbox_unpublished_idx" ON "outbox_events" USING btree ("id") WHERE "outbox_events"."published_at" is null;