import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { callV1, session } from "../test/readCalls";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { testSession, writeV1 } from "../test/writeCalls";

// The account operations on `/v1`, as a Teak app's signed-in person calls
// them: API keys, the language, Save by email and billing, each answered
// in the public shape (`id`, `createdAt`, page objects).

let world: Scenario;
const realFetch = globalThis.fetch;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

afterEach(() => {
  globalThis.fetch = realFetch;
});

const signedIn = { session: testSession(TEAK_USER) };

describe("API keys on /v1", () => {
  it.live("create, list, rotate and revoke a key", () =>
    Effect.gen(function* () {
      const created = yield* writeV1(world, "createApiKey", {
        ...signedIn,
        body: { name: "Laptop" },
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        name: "Laptop",
        access: "full_access",
        status: "active",
      });
      expect(created.body.key).toContain(created.body.keyPrefix);
      expect(created.body).not.toHaveProperty("source");

      const listed = yield* callV1(world, "listApiKeys", {}, undefined, {
        caller: session(),
      });
      expect(listed.status).toBe(200);
      expect(listed.body.items).toEqual([
        expect.objectContaining({
          id: created.body.id,
          name: "Laptop",
          lastUsedAt: null,
        }),
      ]);
      expect(JSON.stringify(listed.body)).not.toContain(created.body.key);

      const rotated = yield* writeV1(world, "rotateApiKey", {
        ...signedIn,
        params: { keyId: created.body.id },
      });
      expect(rotated.status).toBe(200);
      expect(rotated.body.key).not.toBe(created.body.key);

      const revoked = yield* writeV1(world, "revokeApiKey", {
        ...signedIn,
        params: { keyId: rotated.body.id },
      });
      expect(revoked.status).toBe(204);
      expect(revoked.body).toBeNull();
    })
  );

  it.live("create takes an empty body and refuses fields it doesn't know", () =>
    Effect.gen(function* () {
      const bare = yield* writeV1(world, "createApiKey", {
        ...signedIn,
        body: {},
      });
      expect(bare.status).toBe(201);
      const odd = yield* writeV1(world, "createApiKey", {
        ...signedIn,
        body: { name: "x", scope: "read" },
      });
      expect(odd.status).toBe(400);
      expect(odd.body.code).toBe("INVALID_INPUT");
    })
  );
});

describe("The account on /v1", () => {
  it.live("updateMe sets the language getMe reads back", () =>
    Effect.gen(function* () {
      const updated = yield* writeV1(world, "updateMe", {
        ...signedIn,
        body: { locale: "de" },
      });
      expect(updated.status).toBe(200);
      expect(updated.body).toEqual({ locale: "de" });
      const me = yield* callV1(world, "getMe", {}, undefined, {
        caller: session(),
      });
      expect(me.status).toBe(200);
      expect(me.body.data).toMatchObject({
        locale: "de",
        canCreateCard: true,
        setupStartedAt: null,
      });
    })
  );

  it.live("updateMe refuses a language Teak doesn't offer", () =>
    Effect.gen(function* () {
      const refused = yield* writeV1(world, "updateMe", {
        ...signedIn,
        body: { locale: "xx" },
      });
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe("UNSUPPORTED_LOCALE");
    })
  );

  it.live("Save by email turns on and reads back", () =>
    Effect.gen(function* () {
      const before = yield* callV1(world, "getEmailSaving", {}, undefined, {
        caller: session(),
      });
      expect(before.status).toBe(200);
      expect(before.body.enabled).toBe(false);
      const on = yield* writeV1(world, "setEmailSaving", {
        ...signedIn,
        body: { enabled: true },
      });
      expect(on.status).toBe(200);
      expect(on.body).toMatchObject({ enabled: true, lastReceivedAt: null });
      const off = yield* writeV1(world, "setEmailSaving", {
        ...signedIn,
        body: { enabled: false },
      });
      expect(off.body.enabled).toBe(false);
      expect(off.body.address).toBe(on.body.address);
    })
  );

  it.live(
    "billing says whether it's on and that a free account has no plan",
    () =>
      Effect.gen(function* () {
        const billing = yield* callV1(world, "getBilling", {}, undefined, {
          caller: session(),
        });
        expect(billing.status).toBe(200);
        expect(billing.body).toEqual({ enabled: true, subscription: null });
      })
  );
});
