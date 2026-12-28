import { Clock, Effect } from "effect";
import type { ReadResponse } from "../reads/appApi";
import type { ReadEnv } from "../reads/context";
import type { ReadCall } from "../reads/serve";
import { spendLimit } from "./rateLimits";
import { isGlobalDatabaseFailed, vaultWrite, type WriteStores } from "./run";
import type { WriteCall } from "./serve";

// A key's or Connect client's own request limit (`publicApiRequests`), spent
// in the vault. An operation's call names the bucket (`chargeTo`), and the
// vault spends it and does the work in that one call: in a transaction of its
// own first, so a request over the limit does nothing, and one whose work
// fails still counts.

/** When a spent bucket has room again; null when the request was charged. */
export const spendApiRequest = Effect.fnUntraced(function* (
  stores: WriteStores,
  env: ReadEnv,
  teakUserId: string,
  key: string
) {
  const now = yield* Clock.currentTimeMillis;
  return yield* vaultWrite(
    stores,
    { env, global: stores.global, now, teakUserId },
    Effect.fnUntraced(function* (ctx) {
      const spent = yield* spendLimit(ctx, "publicApiRequests", { key });
      return spent.ok ? null : ctx.now + spent.retryAfter;
    })
  ).pipe(
    // Callers see D1's own error, as they do from every vault call.
    Effect.catchIf(isGlobalDatabaseFailed, (failed) => Effect.die(failed.cause))
  );
});

/** `work`, once the bucket the call names has paid for it. */
export const metered = <E, R>(
  stores: WriteStores,
  env: ReadEnv,
  call: ReadCall | WriteCall,
  work: Effect.Effect<ReadResponse, E, R>
) =>
  call.kind !== "v1" || call.chargeTo === undefined
    ? work
    : Effect.flatMap(
        spendApiRequest(stores, env, call.teakUserId, call.chargeTo),
        (limitedUntil) =>
          limitedUntil === null
            ? work
            : // The Worker words the refusal, as each protocol does.
              Effect.succeed<ReadResponse>({
                status: 429,
                body: "",
                headers: [],
                limitedUntil,
              })
      );
