import polarTest from "@convex-dev/polar/test";
import counterTest from "@convex-dev/sharded-counter/test";
import apiKeysTest from "@vllnt/convex-api-keys/test";
import { ConvexError, type Value } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorkosOwner } from "../__tests__/helpers/workosOwner.test-utils";
import { api } from "../_generated/api";
import { UPDATE_REQUIRED_ERROR } from "../movedAccount";
import { type Backend, newBackend, workosIdentity } from "./helpers.testUtils";

const OWNER = "old-build-owner";

beforeEach(() => {
  vi.stubEnv("SITE_URL", "https://app.teakvault.com");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const setup = async () => {
  const t = newBackend();
  polarTest.register(t);
  apiKeysTest.register(t);
  counterTest.register(t, "apiKeys/shardedCounter");
  const workosUserId = await seedWorkosOwner(t, OWNER);
  // Two sessions of one account: an old build on Convex's WebSocket, and
  // the web app (or 1.0.98 and later) on the app API.
  const oldBuild = t.withIdentity(
    workosIdentity(workosUserId, OWNER, {
      sid: "session_OLDBUILD",
      email: "owner@example.test",
    })
  );
  const appApi = t.withIdentity(
    workosIdentity(workosUserId, OWNER, {
      sid: "session_APPAPI",
      email: "owner@example.test",
    })
  );
  return { t, oldBuild, appApi };
};

/** The error data a call failed with, as old apps read it. */
const refusal = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ConvexError);
  return (error as ConvexError<Value>).data;
};

const sessions = (t: Backend) =>
  t.run(async (ctx) =>
    (await ctx.db.query("appApiSessions").take(10)).map((row) => row.sessionId)
  );

const appCall = (backend: { fetch: Backend["fetch"] }, path: string) =>
  backend.fetch(`/app/${path}`, { method: "POST" });

describe("old builds told to update (OLD_BUILDS_MUST_UPDATE)", () => {
  test("off, every session works and the app API records nothing", async () => {
    const { t, oldBuild, appApi } = await setup();
    expect(await oldBuild.query(api.auth.getCurrentUser, {})).toMatchObject({
      _id: OWNER,
    });
    expect((await appCall(appApi, "auth/getCurrentUser")).status).toBe(200);
    expect(await sessions(t)).toEqual([]);
  });

  test("on, a session the app API never served answers Update Teak", async () => {
    vi.stubEnv("OLD_BUILDS_MUST_UPDATE", "true");
    const { oldBuild } = await setup();
    expect(await refusal(oldBuild.query(api.cards.getCards, {}))).toEqual(
      UPDATE_REQUIRED_ERROR
    );
    expect(
      await refusal(
        oldBuild.mutation(api.cards.createCard, { content: "From 1.0.97" })
      )
    ).toEqual(UPDATE_REQUIRED_ERROR);
    // Sign-in answers ok, so the old build opens its library, which says
    // "Update Teak" (those builds show a failed sign-in as a vague error).
    expect(await oldBuild.mutation(api.workosBootstrap.ensureUser, {})).toEqual(
      { status: "ok", teakUserId: OWNER }
    );
  });

  test("on, the app API records its session first, so the web app and new builds keep working", async () => {
    vi.stubEnv("OLD_BUILDS_MUST_UPDATE", "true");
    const { t, oldBuild, appApi } = await setup();
    const me = await appCall(appApi, "auth/getCurrentUser");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ _id: OWNER });
    const signIn = await appCall(appApi, "workosBootstrap/ensureUser");
    expect(await signIn.json()).toEqual({ status: "ok", teakUserId: OWNER });
    expect(await sessions(t)).toEqual(["session_APPAPI"]);
    // The same account's old-build session is still refused.
    expect(await refusal(oldBuild.query(api.cards.getCards, {}))).toEqual(
      UPDATE_REQUIRED_ERROR
    );
  });

  test("an old build updated in place keeps its session, which works once the app API serves it", async () => {
    vi.stubEnv("OLD_BUILDS_MUST_UPDATE", "true");
    const { t, oldBuild } = await setup();
    expect(await refusal(oldBuild.query(api.cards.getCards, {}))).toEqual(
      UPDATE_REQUIRED_ERROR
    );
    // Updated to 1.0.99, the app calls the app API with the same session.
    expect((await appCall(oldBuild, "cards/getCards")).status).toBe(200);
    expect(await sessions(t)).toEqual(["session_OLDBUILD"]);
    expect(await oldBuild.query(api.auth.getCurrentUser, {})).toMatchObject({
      _id: OWNER,
    });
  });
});
