import { defineConfig } from "drizzle-kit";

// D1 `teak-global`. Wrangler applies the SQL files in order
// (`migrations_dir` in wrangler.jsonc).
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/backend/global/schema.ts",
  out: "./migrations/global",
});
