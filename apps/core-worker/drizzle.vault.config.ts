import { defineConfig } from "drizzle-kit";

// Each UserVault Durable Object's SQLite. `migrations.js` bundles the SQL
// files, and the vault applies them when it wakes.
export default defineConfig({
  dialect: "sqlite",
  driver: "durable-sqlite",
  schema: "./src/backend/vault/schema.ts",
  out: "./migrations/vault",
});
