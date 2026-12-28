import { sqliteTable, text } from "../schema/table";

// One user's vault (the UserVault Durable Object's SQLite).
// `src/backend/documents/tables.ts` says where each table lives and why. The
// FTS5 tables (migrations/vault/0002_card_search_fts.sql) aren't modelled here.

export * from "./schema/cards";
export * from "./schema/jobs";
export * from "./schema/library";
export * from "./schema/local";

export const vaultMeta = sqliteTable("vault_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
