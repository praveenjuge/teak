import { Effect } from "effect";
import { sql } from "../vault/sqlExpr";
import { vaultExec } from "../vault/vaultSql";
import type { SeedPack } from "./cards";

// `no-rate-limits`: adds no cards. Triggers in the account's vault backdate
// each rate limit as it's spent, so it is always full: `bun run seed` saves
// its cards one by one, and would wait a minute for every 30.

const BACKDATE = sql`BEGIN UPDATE rate_limits SET ts = 0 WHERE id = NEW.id; END`;

export const noRateLimitsPack: SeedPack = {
  name: "no-rate-limits",
  description: "No cards: lifts the account's rate limits.",
  seed: (bg) =>
    bg.writing(
      Effect.fnUntraced(function* (ctx) {
        yield* vaultExec(ctx.vault, sql`UPDATE rate_limits SET ts = 0`);
        yield* vaultExec(
          ctx.vault,
          sql`CREATE TRIGGER IF NOT EXISTS dev_full_limit_on_insert AFTER INSERT ON rate_limits ${BACKDATE}`
        );
        yield* vaultExec(
          ctx.vault,
          sql`CREATE TRIGGER IF NOT EXISTS dev_full_limit_on_update AFTER UPDATE OF value ON rate_limits ${BACKDATE}`
        );
        return { status: "seeded", cards: 0 };
      })
    ),
};
