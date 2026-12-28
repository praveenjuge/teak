import { API_IDEMPOTENCY_KEY_TTL_MS } from "@teak/shared/constants";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Deferred, Effect, Fiber } from "effect";
import { sha256Hex } from "../../../services/crypto";
import { failureText } from "../../../test/effects";
import { testGlobal } from "../../test/storage";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { type WatchedD1, watchedD1 } from "../../test/watchedD1";
import { documents, writeV1 } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { vaultRows } from "../../vault/vaultSql";
import { vaultWrite } from "../../writes/run";
import { dropExpiredKeys, forgetKeys, idempotently } from "./idempotency";

let world: Scenario;
let d1: WatchedD1;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      d1 = watchedD1(world.d1);
      const global = testGlobal(d1.binding);
      world.stores.global = global;
      world.writeStores.global = global;
    })
  )
);

const save = (content: string, idempotencyKey: string) =>
  writeV1(world, "createCard", { body: { content }, idempotencyKey });

const cardCount = () => documents(world, vault.cards).length;

const keptKeys = Effect.suspend(() =>
  vaultRows<{ key: string }>(
    world.stores.vault
      .sql`SELECT key FROM vault_meta WHERE key LIKE 'idempotency:%'`
  )
);

const request = (idempotencyKey: string) => ({
  idempotencyKey,
  operation: "createCard" as const,
  prepare: {
    env: world.env,
    global: world.stores.global,
    now: Date.now(),
    teakUserId: TEAK_USER,
  },
  requestBody: { content: "x" },
  stores: world.writeStores,
});

describe("a keyed save", () => {
  it.live("is answered again when D1 fails right after the card is in", () =>
    Effect.gen(function* () {
      yield* save("Wakes the vault", "warm-up");
      const { transactionSync } = world.writeStores;
      const before = cardCount();
      world.writeStores.transactionSync = (work) => {
        const result = transactionSync(work);
        d1.down = cardCount() > before;
        return result;
      };
      const first = yield* save("Once only", "key-1");
      expect(first.status).toBe(200);
      d1.down = false;
      world.writeStores.transactionSync = transactionSync;
      const retry = yield* save("Once only", "key-1");
      expect(retry.status).toBe(200);
      expect(retry.body).toEqual(first.body);
      expect(cardCount()).toBe(before + 1);
    })
  );

  it.live("words its answer again when the first one never went out", () =>
    Effect.gen(function* () {
      let saves = 0;
      const attempt = (answer: Effect.Effect<unknown, Error>) =>
        idempotently(
          request("lost"),
          (keep) =>
            vaultWrite(
              world.writeStores,
              request("lost").prepare,
              Effect.fnUntraced(function* (ctx) {
                saves += 1;
                yield* keep(ctx, { saves });
                return { saves };
              })
            ),
          (outcome) => Effect.as(answer, outcome)
        );
      expect(
        yield* failureText(attempt(Effect.fail(new Error("cut off"))))
      ).toContain("cut off");
      expect(yield* attempt(Effect.void)).toEqual({
        status: 200,
        body: { saves: 1 },
      });
      expect(saves).toBe(1);
    })
  );

  it.live("leaves its key free when the write is undone", () =>
    Effect.gen(function* () {
      const failing = idempotently(
        request("undone"),
        (keep) =>
          vaultWrite(
            world.writeStores,
            request("undone").prepare,
            Effect.fnUntraced(function* (ctx) {
              yield* keep(ctx, "kept");
              return yield* Effect.fail(new Error("refused"));
            })
          ),
        Effect.succeed
      );
      expect(yield* failureText(failing)).toContain("refused");
      expect(yield* keptKeys).toEqual([]);
      const retry = yield* idempotently(
        request("undone"),
        () => Effect.succeed("saved"),
        Effect.succeed
      );
      expect(retry).toEqual({ status: 200, body: "saved" });
      // A save whose card was there already keeps its key all the same.
      expect(yield* keptKeys).toHaveLength(1);
    })
  );

  it.live("answers IN_PROGRESS while the same request runs", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      const slow = yield* Effect.forkChild(
        idempotently(
          request("slow"),
          () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(finish)),
              Effect.as("done")
            ),
          Effect.succeed
        )
      );
      yield* Deferred.await(started);
      const again = (requestBody: unknown) =>
        idempotently(
          { ...request("slow"), requestBody },
          () => Effect.succeed("twice"),
          Effect.succeed
        );
      expect(yield* again({ content: "x" })).toMatchObject({
        body: { code: "IN_PROGRESS" },
        headers: { "Retry-After": "1" },
        status: 409,
      });
      expect(yield* again({ content: "y" })).toMatchObject({
        body: { code: "CONFLICT" },
        status: 409,
      });
      yield* Deferred.succeed(finish, undefined);
      expect(yield* Fiber.join(slow)).toEqual({ status: 200, body: "done" });
      expect(yield* again({ content: "x" })).toEqual({
        status: 200,
        body: "done",
      });
    })
  );
});

describe("a key D1 holds from before vaults kept their own", () => {
  const BEFORE = {
    appUrl: "https://teakvault.com/app/?card=card_before",
    cardId: "card_before",
    status: "created",
  };
  const putInD1 = Effect.fnUntraced(function* (
    key: string,
    fields: { expiresAt: number; state: "completed" | "pending" }
  ) {
    const { sql } = world.stores.global;
    yield* sql`INSERT INTO api_idempotency_keys ${sql.insert({
      created_at: 1,
      creation_time: 1,
      expires_at: fields.expiresAt,
      id: key,
      key_hash: yield* sha256Hex(`${TEAK_USER}:${key}`),
      method: "POST",
      path: "/v1/cards",
      request_hash: yield* sha256Hex(
        JSON.stringify({
          body: { content: "From before" },
          method: "POST",
          path: "/v1/cards",
        })
      ),
      response_body: JSON.stringify(BEFORE),
      response_status: 200,
      state: fields.state,
      updated_at: 1,
      user_id: TEAK_USER,
    })}`;
  });

  it.live("is honoured until it expires", () =>
    Effect.gen(function* () {
      const later = Date.now() + 60_000;
      yield* putInD1("done", { expiresAt: later, state: "completed" });
      yield* putInD1("cut-off", { expiresAt: later, state: "pending" });
      yield* putInD1("expired", { expiresAt: 1, state: "completed" });
      expect((yield* save("From before", "done")).body).toEqual(BEFORE);
      expect((yield* save("Another", "done")).body.code).toBe("CONFLICT");
      expect((yield* save("From before", "cut-off")).body.code).toBe(
        "IN_PROGRESS"
      );
      expect(cardCount()).toBe(0);
      expect((yield* save("From before", "expired")).body.status).toBe(
        "created"
      );
      // Still honoured once the vault has kept a key of its own.
      expect((yield* save("From before", "done")).body.cardId).toBe(
        "card_before"
      );
      expect(cardCount()).toBe(1);
    })
  );

  it.live("stops the save when D1 can't say", () =>
    Effect.gen(function* () {
      yield* save("Wakes the vault", "warm-up");
      d1.down = true;
      expect((yield* save("Unsure", "maybe-old")).status).toBe(500);
      expect(cardCount()).toBe(1);
      d1.down = false;
      expect((yield* save("Unsure", "maybe-old")).status).toBe(200);
    })
  );
});

describe("kept keys", () => {
  it.live("go once they expire, and with their account", () =>
    Effect.gen(function* () {
      yield* save("One", "one");
      const db = world.stores.vault;
      yield* dropExpiredKeys(db, Date.now());
      expect(yield* keptKeys).toHaveLength(1);
      yield* dropExpiredKeys(db, Date.now() + API_IDEMPOTENCY_KEY_TTL_MS + 1);
      expect(yield* keptKeys).toEqual([]);
      yield* save("Two", "two");
      yield* forgetKeys(db);
      expect(yield* keptKeys).toEqual([]);
    })
  );
});
