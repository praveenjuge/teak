import { beforeEach, describe, expect, mock, test } from "bun:test";
import { Effect, Layer, ManagedRuntime } from "effect";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import type { TeakEffectClient } from "teak-sdk/effect";
import { Auth } from "../../lib/auth";
import { AuthFailed, type OAuthState } from "../../lib/oauthAuth";
import { type PendingSave, PendingSaves } from "../../lib/pendingSaves";
import { SaveHooks, SaveQueue } from "../../lib/saveQueue";
import { installChromeStorage } from "../helpers/chromeStorage";
import { type ApiRequest, apiEffectClient } from "../helpers/teakClient";

const signedIn: OAuthState = {
  authenticated: true,
  pending: false,
  user: { email: "a@example.com", id: "user_1" },
};

const boot = (options: {
  request: ApiRequest;
  /** Who is signed in, or null when Teak can't be reached to say. */
  state?: () => OAuthState | null;
  signIn?: () => void;
  saved?: (save: PendingSave) => void;
}) => {
  const runtime = ManagedRuntime.make(
    Layer.provideMerge(
      SaveQueue.layer,
      Layer.mergeAll(
        PendingSaves.layerIndexedDb,
        Layer.succeed(
          Auth,
          Auth.of({
            beginSignIn: Effect.sync(() => options.signIn?.()),
            client: (): TeakEffectClient => apiEffectClient(options.request),
            initialize: Effect.void,
            signOut: Effect.succeed(undefined),
            state: Effect.suspend(() => {
              const state = options.state ? options.state() : signedIn;
              return state
                ? Effect.succeed(state)
                : Effect.fail(new AuthFailed({ message: "Failed to fetch" }));
            }),
            token: Effect.succeed(null),
          })
        ),
        Layer.succeed(
          SaveHooks,
          SaveHooks.of({
            onContentSaved: (save) => Effect.sync(() => options.saved?.(save)),
          })
        )
      )
    )
  );
  const queue = <A>(use: (queue: SaveQueue["Service"]) => Effect.Effect<A>) =>
    runtime.runPromise(SaveQueue.use(use));
  const ids = () => runtime.runPromise(PendingSaves.use((store) => store.ids));
  return { queue, ids, dispose: () => runtime.dispose() };
};

const link = {
  kind: "content",
  input: { content: "https://example.com/", source: "context-menu" },
} as const;

beforeEach(() => {
  installChromeStorage();
  globalThis.indexedDB = new IDBFactory();
  globalThis.IDBKeyRange = IDBKeyRange;
});

describe("SaveQueue", () => {
  test("a saved link leaves the queue and marks the page saved", async () => {
    const saved = mock((_save: PendingSave) => undefined);
    const request = mock(async () =>
      Response.json({ status: "created", cardId: "card_1" })
    );
    const background = boot({ request, saved });
    expect(await background.queue((queue) => queue.enqueue(link))).toEqual({
      status: "saved",
      cardId: "card_1",
    });
    expect(await background.ids()).toEqual([]);
    expect(saved.mock.calls[0]?.[0]).toMatchObject({
      ownerId: "user_1",
      input: { content: "https://example.com/" },
    });
    await background.dispose();
  });

  test("a save the network dropped is sent again, under the same key, when the worker wakes", async () => {
    const keys: (string | null)[] = [];
    const online = mock(() => false);
    const request: ApiRequest = (_path, init) => {
      keys.push(new Headers(init?.headers).get("Idempotency-Key"));
      return online()
        ? Promise.resolve(
            Response.json({ status: "created", cardId: "card_1" })
          )
        : Promise.reject(new TypeError("Failed to fetch"));
    };
    const first = boot({ request });
    expect(await first.queue((queue) => queue.enqueue(link))).toMatchObject({
      status: "error",
      code: "NETWORK_ERROR",
    });
    expect(await first.queue((queue) => queue.waitingIds)).toHaveLength(1);
    await first.dispose();

    online.mockReturnValue(true);
    const woken = boot({ request });
    expect(await woken.queue((queue) => queue.resume)).toBeUndefined();
    expect(await woken.ids()).toEqual([]);
    expect(new Set(keys).size).toBe(1);
    await woken.dispose();
  });

  test("asking twice for the same save sends it once", async () => {
    const request = mock(async () => {
      await Bun.sleep(20);
      return Response.json({ status: "created", cardId: "card_1" });
    });
    const background = boot({ request });
    const save: PendingSave = { ...link, id: "save_1", createdAt: Date.now() };
    const [one, two] = await Promise.all([
      background.queue((queue) => queue.run(save, false)),
      background.queue((queue) => queue.run(save, false)),
    ]);
    expect(one).toEqual(two);
    expect(request).toHaveBeenCalledTimes(1);
    await background.dispose();
  });

  test("signed out, a save waits; from the popup it asks to sign in first", async () => {
    let state: OAuthState = { authenticated: false, pending: false };
    const signIn = mock(() => {
      state = signedIn;
    });
    const request = async () =>
      Response.json({ status: "created", cardId: "card_1" });
    const background = boot({ request, signIn, state: () => state });
    expect(
      await background.queue((queue) =>
        queue.enqueue(link, { interactive: false })
      )
    ).toEqual({ status: "unauthenticated" });
    expect(await background.queue((queue) => queue.waitingIds)).toHaveLength(1);
    expect(await background.queue((queue) => queue.enqueue(link))).toEqual({
      status: "saved",
      cardId: "card_1",
    });
    expect(signIn).toHaveBeenCalledTimes(1);
    await background.dispose();
  });

  test("another account's save isn't sent", async () => {
    const request = mock(async () => Response.json({}));
    const background = boot({ request });
    const save: PendingSave = {
      ...link,
      id: "save_2",
      createdAt: 1,
      ownerId: "user_2",
    };
    expect(
      await background.queue((queue) => queue.run(save, false))
    ).toMatchObject({
      code: "ACCOUNT_MISMATCH",
    });
    expect(request).not.toHaveBeenCalled();
    await background.dispose();
  });

  test("a save older than its idempotency key isn't retried", async () => {
    const request = mock(async () => Response.json({}));
    const background = boot({ request });
    const save: PendingSave = {
      ...link,
      id: "save_3",
      createdAt: 1,
      firstAttemptAt: 1,
      ownerId: "user_1",
    };
    expect(
      await background.queue((queue) => queue.run(save, false))
    ).toMatchObject({
      code: "RETRY_EXPIRED",
    });
    expect(request).not.toHaveBeenCalled();
    await background.dispose();
  });

  test("an error no retry can fix drops the save; discarding drops the rest", async () => {
    const background = boot({
      request: async () => Response.json({ status: "created", cardId: "x" }),
    });
    expect(
      await background.queue((queue) =>
        queue.enqueue({
          kind: "content",
          input: { content: "  ", source: "context-menu" },
        })
      )
    ).toMatchObject({ code: "EMPTY_CONTENT" });
    expect(await background.ids()).toEqual([]);
    await background.dispose();

    const offline = boot({
      request: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    await offline.queue((queue) => queue.enqueue(link));
    expect(await offline.ids()).toHaveLength(1);
    await offline.queue((queue) => queue.discardWaiting);
    expect(await offline.ids()).toEqual([]);
    await offline.dispose();
  });

  test("a save that fails reports why once, without what was saved", async () => {
    installChromeStorage({
      runtime: { getManifest: () => ({ version: "1.2.3" }) },
    });
    const realFetch = globalThis.fetch;
    const { BROWSER, WXT_POSTHOG_PROJECT_TOKEN } = process.env;
    delete process.env.BROWSER;
    process.env.WXT_POSTHOG_PROJECT_TOKEN = "phc_test";
    const sent = mock(async (_url: unknown, _init?: RequestInit) =>
      Response.json({ status: 1 })
    );
    globalThis.fetch = sent as unknown as typeof fetch;
    const events = () =>
      sent.mock.calls.flatMap(
        ([, init]) => JSON.parse(String(init?.body)).batch
      );
    let reachable = false;
    const background = boot({
      state: () => (reachable ? signedIn : null),
      request: async () =>
        Response.json(
          { code: "RATE_LIMITED", error: "Too many requests" },
          { status: 429 }
        ),
    });
    try {
      await background.queue((queue) => queue.enqueue(link));
      expect(events()).toEqual([]);

      reachable = true;
      await background.queue((queue) => queue.resume);
      expect(events()).toMatchObject([
        {
          event: "extension_save_failed",
          properties: { error_code: "RATE_LIMITED", via: "content" },
        },
      ]);
      expect(JSON.stringify(events())).not.toContain("example.com");

      await background.queue((queue) => queue.resume);
      expect(events()).toHaveLength(1);
    } finally {
      globalThis.fetch = realFetch;
      for (const [name, value] of Object.entries({
        BROWSER,
        WXT_POSTHOG_PROJECT_TOKEN,
      })) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
      await background.dispose();
    }
  });
});
