import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { drizzle } from "drizzle-orm/d1";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { readAccount, registerAccount } from "../router/accounts";
import { USER_ID } from "../test/authKit";
import { type Scenario, scenario, userDoc } from "../test/vaultScenario";
import { documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { setUpNewAccount } from "../writes/account/signup";
import { runWrite } from "../writes/run";
import { bootstrapRefusal, bootstrapUser, type NewAccount } from "./bootstrap";

// Sign-in's bootstrap on D1: a WorkOS user is linked to its owner, or gets a
// new one whose vault is set up, as `workosBootstrap.ts` answers.

let world: Scenario;
let created: NewAccount[];

beforeEach(async () => {
  world = await scenario();
  created = [];
});

const db = () => drizzle(world.d1, { schema: globalSchema });

const claims = (extra: Record<string, unknown> = {}) => ({
  sub: USER_ID,
  sid: "session_01TEAKAPITEST",
  email: "New.Person@Example.org",
  email_verified: true,
  name: "New Person",
  ...extra,
});

const bootstrap = (
  token: Record<string, unknown> | null,
  { signupsPaused = false, signup = {} } = {}
) =>
  bootstrapUser(db(), token, signup, {
    now: Date.now(),
    signupsPaused,
    setUpNewAccount: (account) => {
      created.push(account);
      return Promise.resolve();
    },
  });

describe("bootstrapUser", () => {
  test("makes a new owner and sets up its vault once", async () => {
    const first = await bootstrap(claims(), {
      signup: { platform: "web", authMethod: "GoogleOAuth" },
    });
    expect(first.status).toBe("ok");
    const [row] = await db().select().from(globalSchema.users);
    expect(row).toMatchObject({
      teakUserId: (first as { teakUserId: string }).teakUserId,
      email: "new.person@example.org",
      emailVerified: true,
      identityOrigin: "workos",
      workosUserId: USER_ID,
      name: "New Person",
    });
    expect(row?.teakUserId).toBe(`teak_${row?.id}`);
    // Born here: the routing table puts it on teak-api in the same batch.
    expect(await readAccount(world.d1, row?.teakUserId ?? "")).toMatchObject({
      backend: "cloudflare",
      workos_user_id: USER_ID,
    });
    expect(created).toEqual([
      {
        teakUserId: row?.teakUserId ?? "",
        email: "new.person@example.org",
        method: "google",
        platform: "web",
      },
    ]);
    const again = await bootstrap(claims({ name: "Renamed" }));
    expect(again).toEqual(first);
    expect(created).toHaveLength(1);
    const [renamed] = await db().select().from(globalSchema.users);
    expect(renamed?.name).toBe("Renamed");
  });

  test("answers each refusal as Convex does", async () => {
    expect(await bootstrap(null)).toEqual({
      status: "quarantined",
      reason: "invalid_session",
    });
    expect(await bootstrap(claims({ email_verified: false }))).toEqual({
      status: "verify_email",
    });
    expect(await bootstrap(claims({ email: "not-an-address" }))).toEqual({
      status: "quarantined",
      reason: "invalid_profile",
    });
    expect(await bootstrap(claims(), { signupsPaused: true })).toEqual({
      status: "frozen",
    });
    await world.put("users", [
      userDoc({ workosUserId: USER_ID, workosDeletedAt: 1 }),
    ]);
    expect(await bootstrap(claims())).toEqual({
      status: "quarantined",
      reason: "workos_deleted_user",
    });
  });

  test("a new vault records its setup, sign-up event and onboarding cards", async () => {
    await runWrite(
      world.writeStores,
      {
        env: world.env,
        global: world.stores.global,
        now: Date.now(),
        teakUserId: "teak_new",
      },
      (ctx) =>
        setUpNewAccount(ctx, {
          teakUserId: "teak_new",
          email: "e2e-person@example.org",
          platform: "web",
        })
    );
    expect(documents(world, vault.vaultSetups)).toEqual([
      expect.objectContaining({ userId: "teak_new" }),
    ]);
    const outbox = documents(world, vault.workflowDispatches);
    expect(outbox.map((row) => row.kind)).toEqual([
      "analyticsEvent",
      "addOnboardingCards",
    ]);
    expect(outbox[0]?.params).toMatchObject({
      event: "user_signed_up",
      distinctId: "teak_new",
      set: { is_internal: true, plan: "free", signup_platform: "web" },
    });
  });
});

describe("bootstrapRefusal", () => {
  const SOURCE = {
    CONVEX_SITE_URL: "https://convex.example.site",
    WORKFLOW_RPC_SECRET: "rpc-secret-0123456789abcdef0123456789",
  };
  const envWith = (vars: Record<string, string> = {}) =>
    ({ GLOBAL_DB: world.d1, ...vars }) as unknown as Env;
  const convexAnswers = (value: unknown) =>
    spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ ok: true, value })
    );
  afterEach(() => {
    (globalThis.fetch as { mockRestore?: () => void }).mockRestore?.();
  });

  test("an account on teak-api signs in here", async () => {
    await registerAccount(world.d1, {
      backend: "cloudflare",
      teakUserId: "teak_born",
      workosUserId: USER_ID,
    });
    expect(await bootstrapRefusal(envWith(), claims())).toBeNull();
  });

  test("an account on Convex, or moving, is told to try again", async () => {
    await registerAccount(world.d1, {
      backend: "convex",
      teakUserId: "teak_convex",
      workosUserId: USER_ID,
    });
    const answer = await bootstrapRefusal(envWith(), claims());
    expect(answer?.status).toBe(503);
    expect(answer?.headers).toContainEqual(["Retry-After", "5"]);
  });

  test("a new account isn't made here while new accounts go to Convex", async () => {
    expect((await bootstrapRefusal(envWith(), claims()))?.status).toBe(501);
  });

  test("a new account is made here once they're born here, unless Convex has it", async () => {
    const cloudflare = envWith({
      NEW_ACCOUNT_BACKEND: "cloudflare",
      ...SOURCE,
    });
    const nobody = convexAnswers(null);
    expect(await bootstrapRefusal(cloudflare, claims())).toBeNull();
    expect(nobody).toHaveBeenCalledTimes(1);
    nobody.mockRestore();

    convexAnswers({ moved: false, teakUserId: "teak_missed" });
    const answer = await bootstrapRefusal(cloudflare, claims());
    expect(answer?.status).toBe(503);
    expect(await readAccount(world.d1, "teak_missed")).toMatchObject({
      backend: "convex",
      workos_user_id: USER_ID,
    });
  });
});
