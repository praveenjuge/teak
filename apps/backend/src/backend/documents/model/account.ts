import { Schema } from "effect";
import { IdOf } from "./ids";

// The account: who it is, how it signs in, its email saving, its files and
// its deletion.

export const users = Schema.Struct({
  id: IdOf("users"),
  creationTime: Schema.Number,
  identityOrigin: Schema.optional(Schema.Literal("workos")),
  workosUserId: Schema.optional(Schema.String),
  workosDeletedAt: Schema.optional(Schema.Number),
  name: Schema.optional(Schema.String),
  deletionStartedAt: Schema.optional(Schema.Number),
  deletedAt: Schema.optional(Schema.Number),
  teakUserId: Schema.String,
  email: Schema.String,
  emailVerified: Schema.Boolean,
});

export const workosConsents = Schema.Struct({
  id: IdOf("workosConsents"),
  creationTime: Schema.Number,
  revokedAt: Schema.optional(Schema.Number),
  disconnectCompletedAt: Schema.optional(Schema.Number),
  workosUserId: Schema.String,
  firstSeenAt: Schema.Number,
  consentId: Schema.String,
  userId: Schema.String,
  clientId: Schema.String,
  lastSeenAt: Schema.Number,
});

export const appApiSessions = Schema.Struct({
  id: IdOf("appApiSessions"),
  creationTime: Schema.Number,
  sessionId: Schema.String,
  firstSeenAt: Schema.Number,
});

export const apiKeyAuthCache = Schema.Struct({
  id: IdOf("apiKeyAuthCache"),
  creationTime: Schema.Number,
  userId: Schema.String,
  tokenHash: Schema.String,
  keyId: Schema.String,
  rateLimitKey: Schema.String,
  verifiedAt: Schema.Number,
});

export const apiIdempotencyKeys = Schema.Struct({
  id: IdOf("apiIdempotencyKeys"),
  creationTime: Schema.Number,
  leaseToken: Schema.optional(Schema.String),
  expiresAt: Schema.Number,
  userId: Schema.String,
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
  state: Schema.Literals(["pending", "completed"]),
  keyHash: Schema.String,
  method: Schema.String,
  path: Schema.String,
  requestHash: Schema.String,
  responseStatus: Schema.Number,
  responseBody: Schema.Any,
});

export const devPushLeases = Schema.Struct({
  id: IdOf("devPushLeases"),
  creationTime: Schema.Number,
  holderId: Schema.optional(Schema.String),
  holderLabel: Schema.optional(Schema.String),
  lastPush: Schema.optional(
    Schema.Struct({
      label: Schema.String,
      commit: Schema.String,
      at: Schema.Number,
    })
  ),
  name: Schema.String,
  expiresAt: Schema.Number,
});

export const inboundEmailSettings = Schema.Struct({
  id: IdOf("inboundEmailSettings"),
  creationTime: Schema.Number,
  lastReceivedAt: Schema.optional(Schema.Number),
  userId: Schema.String,
  updatedAt: Schema.Number,
  createdAt: Schema.Number,
  enabled: Schema.Boolean,
});

export const inboundEmailReceipts = Schema.Struct({
  id: IdOf("inboundEmailReceipts"),
  creationTime: Schema.Number,
  pendingAttachments: Schema.optional(
    Schema.Array(
      Schema.Struct({
        cardId: Schema.optional(IdOf("cards")),
        claimToken: Schema.optional(Schema.String),
        claimedAt: Schema.optional(Schema.Number),
        fileKey: Schema.String,
        fileName: Schema.String,
        mimeType: Schema.String,
        state: Schema.Literals(["pending", "done", "unclaimed", "dropped"]),
        index: Schema.Number,
        size: Schema.Number,
      })
    )
  ),
  createdAt: Schema.Number,
  messageKey: Schema.String,
  outcome: Schema.Literals(["saved", "dropped_limit", "dropped_rate", "empty"]),
  cardIds: Schema.Array(IdOf("cards")),
});

export const accountStorageObjects = Schema.Struct({
  id: IdOf("accountStorageObjects"),
  creationTime: Schema.Number,
  exportJobId: Schema.optional(IdOf("exportJobs")),
  userId: Schema.String,
  key: Schema.String,
});

export const accountDeletionStates = Schema.Struct({
  id: IdOf("accountDeletionStates"),
  creationTime: Schema.Number,
  workosUserId: Schema.optional(Schema.String),
  generation: Schema.optional(Schema.Number),
  initiationProvider: Schema.optional(Schema.Literal("workos")),
  stage: Schema.optional(Schema.Number),
  localConsentCursor: Schema.optional(Schema.String),
  writerTable: Schema.optional(Schema.Literals(["exportJobs", "importJobs"])),
  writerCursor: Schema.optional(Schema.String),
  writersPrepared: Schema.optional(Schema.Boolean),
  storageProgress: Schema.optional(
    Schema.Struct({
      kind: Schema.Literals([
        "cards",
        "imports",
        "exports",
        "uploads",
        "objects",
      ]),
      fingerprint: Schema.String,
      offset: Schema.Number,
    })
  ),
  workflowId: Schema.optional(Schema.String),
  nextAttemptAt: Schema.optional(Schema.Number),
  failureCode: Schema.optional(Schema.String),
  userId: Schema.String,
  startedAt: Schema.Number,
});
