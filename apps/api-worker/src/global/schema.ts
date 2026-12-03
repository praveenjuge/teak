import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// D1 `teak-global`: tables that span users. Rows keep their Convex IDs as
// opaque text keys, and new rows get the same shape. Phase 9 maps the rest
// of Convex's global tables here.

/** Convex `apiIdempotencyKeys`: replayable responses for `Idempotency-Key`. */
export const apiIdempotencyKeys = sqliteTable(
  "api_idempotency_keys",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    keyHash: text("key_hash").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    requestHash: text("request_hash").notNull(),
    state: text("state", { enum: ["pending", "completed"] }).notNull(),
    leaseToken: text("lease_token"),
    responseStatus: integer("response_status").notNull(),
    responseBody: text("response_body", { mode: "json" }),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("api_idempotency_keys_user_key_hash").on(
      table.userId,
      table.keyHash
    ),
    index("api_idempotency_keys_expires_at").on(table.expiresAt),
  ]
);
