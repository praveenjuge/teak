import { LIVE_AUTH_PROTOCOL_PREFIX } from "@teak/api/live";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Layer } from "effect";
import { Containers, Vaults } from "../services";
import type { Env } from "./env";
import { liveSocket } from "./live";
import { authKit, CLIENT_ID } from "./test/authKit";
import { scenario, userDoc } from "./test/vaultScenario";

const world = await Effect.runPromise(
  Effect.tap(scenario(), (made) => made.put("users", [userDoc()]))
);

const env = () =>
  ({
    ...world.env,
    GLOBAL_DB: world.d1,
    WORKOS_CLIENT_ID: CLIENT_ID,
  }) as unknown as Env;

/** An upgrade's answer, which only the Workers runtime can construct. */
const upgraded = () =>
  Object.defineProperty(new Response(null), "status", { value: 101 });

/**
 * Opens the live socket with `token`, for which the vault answers `answer`.
 * The fetcher never finishes starting.
 */
const open = (token: string, answer = upgraded) => {
  const woken: string[] = [];
  const waiting: Promise<unknown>[] = [];
  const containers = Layer.succeed(Containers, {
    post: () => Effect.die(new Error("no link to fetch")),
    probe: (host, path) => {
      woken.push(`${host} ${path}`);
      return Effect.never;
    },
  });
  const vaults = Vaults.layer({
    getByName: () => ({ fetch: () => Promise.resolve(answer()) }),
  } as unknown as Env["USER_VAULT"]);
  return liveSocket(
    new Request("https://teak.test/app/live", {
      headers: {
        "Sec-WebSocket-Protocol": `${LIVE_AUTH_PROTOCOL_PREFIX}${token}`,
        Upgrade: "websocket",
      },
    }),
    env(),
    authKit.keySet,
    { waitUntil: (promise) => void waiting.push(promise) }
  ).pipe(
    Effect.catchTag("HttpAnswer", ({ response }) => Effect.succeed(response)),
    Effect.provide(Layer.merge(containers, vaults)),
    Effect.map(({ status }) => ({ status, waiting: waiting.length, woken }))
  );
};

describe("the live socket's route", () => {
  it.live("opening a Teak app wakes the link fetcher, without waiting", () =>
    Effect.gen(function* () {
      const token = yield* authKit.sign();
      expect(yield* open(token)).toEqual({
        status: 101,
        waiting: 1,
        woken: ["fetcher /health"],
      });
    })
  );

  it.live("a session the vault says has signed out wakes nothing", () =>
    Effect.gen(function* () {
      const token = yield* authKit.sign();
      const signedOut = () => new Response(null, { status: 401 });
      expect(yield* open(token, signedOut)).toEqual({
        status: 401,
        waiting: 0,
        woken: [],
      });
    })
  );

  it.live("a credential that doesn't check out wakes nothing", () =>
    Effect.gen(function* () {
      const expired = yield* authKit.sign({}, { expiresIn: -60 });
      expect(yield* open(expired)).toEqual({
        status: 401,
        waiting: 0,
        woken: [],
      });
    })
  );
});
