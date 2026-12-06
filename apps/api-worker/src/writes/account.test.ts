import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { validateKey } from "../global/apiKeys";
import * as globalSchema from "../global/schema";
import { USER_ID } from "../test/authKit";
import { fakeBucket } from "../test/bucket";
import { callApp } from "../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents, writeApp } from "../test/writeCalls";
import { backupKey } from "../vault/backup";
import * as vault from "../vault/schema";
import { continueAccountDeletion, vaultIsDeleting } from "./account/deletion";

// The account writes (src/writes/account): API keys, Settings' switches,
// signed-in devices and account deletion, each against the vault and D1 as
// Convex's mutations and actions leave them.

let world: Scenario;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const global = () => drizzle(world.d1, { schema: globalSchema });
const workosEnv = { WORKOS_API_KEY: "sk_test_workos" };

/** WorkOS's Management API, answering what each test needs. */
const fakeWorkos = (
  answer: (request: Request) => Response | Promise<Response>
) => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    calls.push(`${request.method} ${new URL(request.url).pathname}`);
    return await answer(request);
  }) as typeof fetch;
  return calls;
};

const outbox = () => documents(world, vault.workflowDispatches);

describe("API keys", () => {
  test("mint a key whose hash D1 checks, list it masked, and revoke it", async () => {
    const created = await writeApp(world, "apiKeys:createUserApiKey", {
      name: "  Laptop \n script ",
    });
    expect(created.status).toBe(200);
    const { key, id, keyPrefix } = created.body;
    expect(key).toMatch(/^teakapi_secret_live_[0-9a-f]{8}_[0-9a-f]{64}$/);
    expect(created.body).toMatchObject({
      name: "Laptop script",
      access: "full_access",
      source: "component",
      status: "active",
    });
    const validated = await validateKey(global(), key, Date.now());
    expect(validated).toMatchObject({ keyId: id, ownerId: TEAK_USER });

    const listed = await callApp(world, "apiKeys:listUserApiKeys");
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual([
      expect.objectContaining({
        id,
        keyPrefix,
        maskedKey: `teakapi_secret_live_${keyPrefix}_••••••••`,
        status: "active",
      }),
    ]);

    expect(
      (await writeApp(world, "apiKeys:revokeUserApiKey", { keyId: id })).status
    ).toBe(200);
    expect(await validateKey(global(), key, Date.now())).toBe(false);
    expect((await callApp(world, "apiKeys:listUserApiKeys")).body).toEqual([]);
    expect(outbox().map((row) => row.kind)).toEqual(["purgeEdgeIdentity"]);
  });

  test("regenerating keeps the name and retires the old key", async () => {
    const first = await writeApp(world, "apiKeys:createUserApiKey", {
      name: "CI",
    });
    const rotated = await writeApp(world, "apiKeys:rotateUserApiKey", {
      keyId: first.body.id,
    });
    expect(rotated.status).toBe(200);
    expect(rotated.body.name).toBe("CI");
    expect(rotated.body.id).not.toBe(first.body.id);
    expect(await validateKey(global(), first.body.key, Date.now())).toBe(false);
    expect(
      await validateKey(global(), rotated.body.key, Date.now())
    ).toBeTruthy();
    const missing = await writeApp(world, "apiKeys:rotateUserApiKey", {
      keyId: first.body.id,
    });
    expect(missing.status).toBe(500);
  });

  test("stops at ten active keys, and at the minting limit", async () => {
    for (let i = 0; i < 10; i++) {
      // Each mint spends the minting limit; let it refill between them.
      await world.writeStores.vault.delete(vault.rateLimits).run();
      expect(
        (await writeApp(world, "apiKeys:createUserApiKey", {})).status
      ).toBe(200);
    }
    await world.writeStores.vault.delete(vault.rateLimits).run();
    const full = await writeApp(world, "apiKeys:createUserApiKey", {});
    expect(full.status).toBe(500);
    const revoked = await writeApp(world, "apiKeys:revokeAllUserApiKeys");
    expect(revoked.body).toEqual({ hasMore: false, revokedCount: 10 });
    expect((await callApp(world, "apiKeys:listUserApiKeys")).body).toEqual([]);
  });

  test("refuse a signed-out caller", async () => {
    const answer = await writeApp(
      world,
      "apiKeys:createUserApiKey",
      {},
      { teakUserId: null }
    );
    expect(answer.status).toBe(401);
    expect(answer.body.code).toBe("UNAUTHENTICATED");
  });
});

describe("Settings", () => {
  test("the language is stored once and kept", async () => {
    const set = await writeApp(world, "settings/preferences:setLocale", {
      locale: "de",
    });
    expect(set.body).toEqual({ locale: "de" });
    await writeApp(world, "settings/preferences:setLocale", { locale: "de" });
    expect(
      documents(world, vault.userPreferences).map((row) => row.locale)
    ).toEqual(["de"]);
    const refused = await writeApp(world, "settings/preferences:setLocale", {
      locale: "xx",
    });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("UNSUPPORTED_LOCALE");
  });

  test("Save by email turns on and off in D1, and queues each change", async () => {
    expect((await writeApp(world, "inbound/settings:enable")).status).toBe(200);
    const [row] = await global()
      .select()
      .from(globalSchema.inboundEmailSettings);
    expect(row?.enabled).toBe(true);
    // Turning it on again changes nothing.
    await world.writeStores.vault.delete(vault.rateLimits).run();
    await writeApp(world, "inbound/settings:enable");
    await world.writeStores.vault.delete(vault.rateLimits).run();
    await writeApp(world, "inbound/settings:disable");
    const [after] = await global()
      .select()
      .from(globalSchema.inboundEmailSettings);
    expect(after?.enabled).toBe(false);
    expect(
      outbox().map((dispatch) => (dispatch.params as { event: string }).event)
    ).toEqual(["email_save_toggled", "email_save_toggled"]);
  });

  test("Save by email needs a verified sign-in address", async () => {
    await global()
      .update(globalSchema.users)
      .set({ emailVerified: false })
      .where(eq(globalSchema.users.teakUserId, TEAK_USER));
    const refused = await writeApp(world, "inbound/settings:enable");
    expect(refused.body.code).toBe("EMAIL_UNVERIFIED");
  });
});

describe("Signed-in devices", () => {
  test("lists live sessions as Settings shows them", async () => {
    const calls = fakeWorkos(() =>
      Response.json({
        data: [
          {
            id: "session_01CURRENT",
            user_id: USER_ID,
            status: "active",
            user_agent:
              "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15",
            created_at: "2026-12-01T00:00:00.000Z",
            updated_at: "2026-12-02T00:00:00.000Z",
            expires_at: "2099-01-01T00:00:00.000Z",
          },
          {
            id: "session_01ENDED",
            user_id: USER_ID,
            status: "revoked",
            user_agent: null,
            created_at: "2026-11-01T00:00:00.000Z",
            expires_at: "2099-01-01T00:00:00.000Z",
          },
        ],
        list_metadata: { after: null },
      })
    );
    const answer = await writeApp(
      world,
      "securitySessions:listAuthkitSessions",
      { paginationOpts: { numItems: 20, cursor: null } },
      { env: workosEnv }
    );
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      page: [
        {
          id: "session_01CURRENT",
          name: "Safari on macOS",
          agent: { kind: "browser", browser: "safari", os: "macos" },
          signedInAt: Date.parse("2026-12-01T00:00:00.000Z"),
          lastActiveAt: Date.parse("2026-12-02T00:00:00.000Z"),
          current: false,
        },
      ],
      isDone: true,
      continueCursor: "",
    });
    expect(calls).toEqual([`GET /user_management/users/${USER_ID}/sessions`]);
  });
});

describe("Account deletion", () => {
  let backups: ReturnType<typeof fakeBucket>;
  beforeEach(() => {
    backups = fakeBucket();
  });
  const deps = () => ({
    env: { ...world.env, ...workosEnv, VAULT_BACKUPS: backups.bucket },
    global: global(),
    now: Date.now,
    stores: world.writeStores,
    teakUserId: TEAK_USER,
  });

  test("starts: the state, the owner marked, the vault set to run it", async () => {
    const answer = await writeApp(world, "accountDeletion:deleteMyAccount");
    expect(answer.status).toBe(200);
    const [state] = await global()
      .select()
      .from(globalSchema.accountDeletionStates);
    expect(state).toMatchObject({
      userId: TEAK_USER,
      stage: 0,
      generation: 1,
      workosUserId: USER_ID,
    });
    const [owner] = await global().select().from(globalSchema.users);
    expect(owner?.deletionStartedAt).toBe(state?.startedAt ?? -1);
    expect(vaultIsDeleting(world.writeStores)).toBe(true);
    // A second call while it runs is a no-op.
    expect(
      (await writeApp(world, "accountDeletion:deleteMyAccount")).status
    ).toBe(200);
  });

  test("runs every stage: keys revoked, vault emptied, WorkOS user deleted, owner kept", async () => {
    const key = await writeApp(world, "apiKeys:createUserApiKey", {});
    await writeApp(world, "cards:createCard", { content: "A note to forget" });
    await writeApp(world, "folders:createFolder", { name: "Reading" });
    await world.put("accountStorageObjects", [
      doc("accountStorageObjects", {
        userId: TEAK_USER,
        key: `users/${TEAK_USER}/exports/x.zip`,
      }),
    ]);
    // A card embedded earlier, whose vector the deletion must find.
    await world.put("cardEmbeddings", [
      doc("cardEmbeddings", {
        cardId: "k_embedded",
        shard: 0,
        userId: TEAK_USER,
      }),
    ]);
    await backups.bucket.put(
      backupKey(TEAK_USER, Date.now()),
      new Uint8Array(1)
    );
    await backups.bucket.put(
      backupKey("teak_someone_else", 1),
      new Uint8Array(1)
    );
    await writeApp(world, "accountDeletion:deleteMyAccount");
    const calls = fakeWorkos(() => new Response(null, { status: 202 }));

    expect(await continueAccountDeletion(deps())).toBeNull();

    // Its backups went with it; another account's stayed.
    expect([...backups.objects.keys()]).toEqual([
      expect.stringContaining("teak_someone_else"),
    ]);

    expect(calls).toEqual([`DELETE /user_management/users/${USER_ID}`]);
    expect(await validateKey(global(), key.body.key, Date.now())).toBe(false);
    expect(documents(world, vault.cards)).toEqual([]);
    expect(documents(world, vault.folders)).toEqual([]);
    expect(documents(world, vault.cardSearchDocuments)).toEqual([]);
    expect(
      await global().select().from(globalSchema.accountStorageObjects)
    ).toEqual([]);
    expect(
      await global().select().from(globalSchema.accountDeletionStates)
    ).toEqual([]);
    const [owner] = await global().select().from(globalSchema.users);
    expect(owner?.deletedAt).toBeNumber();
    expect(owner?.name).toBeNull();
    expect(vaultIsDeleting(world.writeStores)).toBe(false);
    // Beside what the card's save queued, the deletion's own work.
    expect(outbox().map((row) => row.kind)).toEqual(
      expect.arrayContaining([
        "deleteAnalyticsPerson",
        "deleteObjects",
        "purgeEdgeIdentity",
        "purgeUserVectors",
      ])
    );
    expect(
      outbox().find((row) => row.kind === "purgeUserVectors")?.params
    ).toEqual({ ids: ["k_embedded"], shard: 0 });
  });

  test("a failed stage is recorded and retried later, where it stopped", async () => {
    await writeApp(world, "accountDeletion:deleteMyAccount");
    fakeWorkos(() => new Response("down", { status: 500 }));
    const retryAt = await continueAccountDeletion(deps());
    expect(retryAt).toBeGreaterThan(Date.now());
    const [state] = await global()
      .select()
      .from(globalSchema.accountDeletionStates);
    expect(state?.stage).toBe(4);
    expect(state?.failureCode).toBe("account_deletion_stage_4_failed");
    // Not before it is due.
    expect(await continueAccountDeletion(deps())).toBe(retryAt);
    fakeWorkos(() => new Response(null, { status: 404 }));
    expect(
      await continueAccountDeletion({
        ...deps(),
        now: () => (retryAt ?? 0) + 1,
      })
    ).toBeNull();
  });
});
