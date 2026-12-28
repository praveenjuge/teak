import { Schema } from "effect";
import { IdOf } from "./ids";

// What background work keeps between runs.

export const workflowDispatches = Schema.Struct({
  id: IdOf("workflowDispatches"),
  creationTime: Schema.Number,
  keys: Schema.optional(Schema.Array(Schema.String)),
  error: Schema.optional(Schema.String),
  cardId: Schema.optional(IdOf("cards")),
  rev: Schema.optional(Schema.Number),
  instanceId: Schema.optional(Schema.String),
  params: Schema.optional(
    Schema.Union([
      Schema.Struct({
        archiveOnly: Schema.optional(Schema.Literal(true)),
        articleOnly: Schema.optional(Schema.Literal(true)),
        metadataOnly: Schema.optional(Schema.Literal(true)),
        quick: Schema.optional(Schema.Literal(true)),
        refresh: Schema.optional(Schema.Literal(true)),
        cardId: IdOf("cards"),
        rev: Schema.Number,
      }),
      Schema.Struct({
        userId: Schema.String,
        jobId: IdOf("exportJobs"),
      }),
      Schema.Struct({
        jobId: IdOf("importJobs"),
      }),
      Schema.Struct({
        generation: Schema.Number,
        stateId: IdOf("accountDeletionStates"),
      }),
      Schema.Struct({
        appVersion: Schema.optional(Schema.String),
        distinctId: Schema.optional(Schema.String),
        set: Schema.optional(Schema.Any),
        event: Schema.String,
        properties: Schema.Any,
        timestamp: Schema.String,
        uuid: Schema.String,
      }),
      Schema.Struct({
        args: Schema.Unknown,
        name: Schema.String,
      }),
    ])
  ),
  sentAt: Schema.optional(Schema.Number),
  finishedAt: Schema.optional(Schema.Number),
  attempts: Schema.optional(Schema.Number),
  reset: Schema.optional(Schema.Literal(true)),
  lastReconciledAt: Schema.optional(Schema.Number),
  kind: Schema.Literals([
    "cardProcessing",
    "export",
    "import",
    "accountDeletion",
    "deleteObjects",
    "analyticsEvent",
    "vaultTask",
  ]),
  createdAt: Schema.Number,
  key: Schema.String,
  state: Schema.Literals(["pending", "failed", "sent", "done"]),
  notBefore: Schema.Number,
});

export const sweepCursors = Schema.Struct({
  id: IdOf("sweepCursors"),
  creationTime: Schema.Number,
  name: Schema.Literal("vectorLedger"),
  updatedAt: Schema.Number,
  cursor: Schema.Union([Schema.String, Schema.Null]),
});

export const operationalRetentionStates = Schema.Struct({
  id: IdOf("operationalRetentionStates"),
  creationTime: Schema.Number,
  updatedAt: Schema.Number,
  kind: Schema.Literal("idempotency"),
  cursor: Schema.Union([Schema.String, Schema.Null]),
  cutoff: Schema.Number,
});
