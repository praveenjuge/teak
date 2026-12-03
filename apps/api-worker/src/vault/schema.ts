import { sqliteTable, text } from "drizzle-orm/sqlite-core";

// One user's vault (the UserVault Durable Object's SQLite): every Convex table
// whose rows belong to one user. `src/copy/tables.ts` says where each Convex
// table lives and why. Keyword search is FTS5 over `card_search_documents` and
// `card_text_contents` (migrations/vault/0002_card_search_fts.sql), which
// Drizzle doesn't model.

export * from "./schema/cards";
export * from "./schema/jobs";
export * from "./schema/library";
export * from "./schema/local";

/** Facts about the vault itself, one row per key (`created_at`, …). */
export const vaultMeta = sqliteTable("vault_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
