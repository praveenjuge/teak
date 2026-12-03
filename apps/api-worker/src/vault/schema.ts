import { sqliteTable, text } from "drizzle-orm/sqlite-core";

// One user's vault (the UserVault Durable Object's SQLite). Phase 9 maps the
// per-user Convex tables here.

/** Facts about the vault itself, one row per key (`created_at`, …). */
export const vaultMeta = sqliteTable("vault_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
