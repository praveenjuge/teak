import { Clock, Effect } from "effect";
import { type ReadCall, readAnswer } from "../reads/serve";
import { vaultRows } from "../vault/vaultSql";
import { metered, spendApiRequest } from "../writes/requestLimit";
import { type WriteCall, writeAnswer } from "../writes/serve";
import { type Scenario, TEAK_USER } from "./vaultScenario";

/**
 * The scenario's vault as the Worker calls it, request limit included, with
 * every call it gets listed in `calls`.
 */
export const fakeVault = (world: Scenario, calls: string[] = []) => ({
  serveRead: (call: ReadCall) => {
    calls.push("serveRead");
    return Effect.runPromise(
      metered(
        world.writeStores,
        world.env,
        call,
        readAnswer(world.stores, world.env, call)
      )
    );
  },
  serveWrite: (call: WriteCall) => {
    calls.push("serveWrite");
    return Effect.runPromise(
      metered(
        world.writeStores,
        world.env,
        call,
        writeAnswer(world.writeStores, world.env, call)
      )
    );
  },
  chargeApiRequest: (teakUserId: string, key: string) => {
    calls.push("chargeApiRequest");
    return Effect.runPromise(
      spendApiRequest(world.writeStores, world.env, teakUserId, key).pipe(
        Effect.map((retryAt) =>
          retryAt === null ? { ok: true } : { ok: false, retryAt }
        )
      )
    );
  },
});

/** Empties a request limit's bucket (`requestBucket`) for half a minute. */
export const spendRequestLimit = (world: Scenario, bucket: string) =>
  Effect.gen(function* () {
    yield* spendApiRequest(world.writeStores, world.env, TEAK_USER, bucket);
    const until = (yield* Clock.currentTimeMillis) + 30_000;
    yield* vaultRows(
      world.stores.vault
        .sql`UPDATE rate_limits SET value = 0, ts = ${until} WHERE limit_key = ${bucket}`
    );
  });
