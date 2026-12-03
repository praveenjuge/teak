import polarTest from "@convex-dev/polar/test";
import {
  signWorkflowRpcRequest,
  WORKFLOW_RPC_PATH,
  type WorkflowRpcResponse,
} from "@teak/files-protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { newBackend } from "./helpers.testUtils";

// What teak-api reads when it copies an account: every row of one user, a
// page at a time, and nothing of anyone else's.

const OWNER = "teak_owner";
const OTHER = "teak_other";
const SECRET = "workflow-rpc-test-secret";
const SITE_URL = "https://copy-deployment.convex.site";

const setup = async () => {
  const t = newBackend();
  polarTest.register(t);
  const ids = await t.run(async (ctx) => {
    const card = (userId: string, content: string) =>
      ctx.db.insert("cards", {
        content,
        createdAt: 1,
        savedAt: 1,
        type: "text",
        updatedAt: 1,
        userId,
      });
    const cards: Id<"cards">[] = [];
    for (const content of ["one", "two", "three", "four", "five"]) {
      cards.push(await card(OWNER, content));
    }
    const otherCard = await card(OTHER, "not yours");
    const folder = (userId: string) =>
      ctx.db.insert("folders", {
        createdAt: 1,
        kind: "manual",
        name: "Reading",
        nameKey: "reading",
        updatedAt: 1,
        userId,
      });
    const folderId = await folder(OWNER);
    const otherFolder = await folder(OTHER);
    for (const shard of [1, 2]) {
      await ctx.db.insert("folderCardCounts", {
        count: shard,
        folderId,
        shard,
        userId: OWNER,
      });
    }
    await ctx.db.insert("folderCardCounts", {
      count: 9,
      folderId: otherFolder,
      shard: 1,
      userId: OTHER,
    });
    // A tag sync state from before rows carried `userId`, found through
    // its card.
    await ctx.db.insert("cardSearchTagSyncStates", {
      cardId: cards[0],
      generation: 1,
      offset: 0,
      pending: false,
      phase: "complete",
      tagGeneration: 1,
    });
    await ctx.db.insert("cardSearchTagSyncStates", {
      cardId: otherCard,
      generation: 1,
      offset: 0,
      pending: false,
      phase: "complete",
      tagGeneration: 1,
      userId: OTHER,
    });
    await ctx.db.insert("users", {
      email: "owner@example.org",
      emailVerified: true,
      teakUserId: OWNER,
    });
    await ctx.db.insert("fileUploadSessions", {
      createdAt: 1,
      expiresAt: 2,
      fileLastModified: 1,
      fileName: "a.pdf",
      fileSize: 10,
      fileType: "application/pdf",
      partSize: 5,
      parts: [],
      sourceKey: "uploads/a",
      status: "uploading",
      teakUserId: OWNER,
      updatedAt: 1,
      uploadId: "upload-1",
      userId: "identity-key-owner",
    });
    return { cards, folderId };
  });
  await t.run(async (ctx) => {
    await ctx.runMutation(components.polar.lib.insertCustomer, {
      id: "cus_owner",
      userId: OWNER,
    });
    await ctx.runMutation(components.polar.lib.createSubscription, {
      subscription: {
        id: "sub_owner",
        customerId: "cus_owner",
        createdAt: "2026-10-12T00:00:00.000Z",
        modifiedAt: null,
        amount: 500,
        currency: "usd",
        recurringInterval: "month",
        status: "active",
        currentPeriodStart: "2026-10-12T00:00:00.000Z",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        startedAt: "2026-10-12T00:00:00.000Z",
        endedAt: null,
        productId: "prod_pro",
        checkoutId: null,
        metadata: {},
      },
    });
  });
  return { t, ...ids };
};

type Backend = Awaited<ReturnType<typeof setup>>["t"];

const readAll = async (
  t: Backend,
  table: string,
  numItems: number,
  userId = OWNER
) => {
  const docs: Record<string, unknown>[] = [];
  const pages: number[] = [];
  let cursor: string | null = null;
  do {
    const page: { cursor: string | null; docs: Record<string, unknown>[] } =
      await t.query(internal.accountCopy.readPage, {
        table,
        userId,
        cursor,
        numItems,
      });
    docs.push(...page.docs);
    pages.push(page.docs.length);
    cursor = page.cursor;
  } while (cursor !== null);
  return { docs, pages };
};

describe("accountCopy:readPage", () => {
  test("pages through one user's rows and no one else's", async () => {
    const { cards, t } = await setup();
    const { docs, pages } = await readAll(t, "cards", 2);
    expect(docs.map((doc) => doc._id).sort()).toEqual([...cards].sort());
    expect(pages.slice(0, 3)).toEqual([2, 2, 1]);
    expect(docs.every((doc) => doc.userId === OWNER)).toBe(true);
  });

  test("reads users and upload sessions by their Teak user ID", async () => {
    const { t } = await setup();
    const users = await readAll(t, "users", 10);
    expect(users.docs.map((doc) => doc.email)).toEqual(["owner@example.org"]);
    const uploads = await readAll(t, "fileUploadSessions", 10);
    expect(uploads.docs.map((doc) => doc.uploadId)).toEqual(["upload-1"]);
  });

  test("reads a folder's count shards through the user's folders", async () => {
    const { folderId, t } = await setup();
    const { docs } = await readAll(t, "folderCardCounts", 1);
    expect(docs.map((doc) => [doc.folderId, doc.shard])).toEqual([
      [folderId, 1],
      [folderId, 2],
    ]);
  });

  test("reads tag sync states through the user's cards, without a userId", async () => {
    const { cards, t } = await setup();
    const { docs } = await readAll(t, "cardSearchTagSyncStates", 2);
    expect(docs.map((doc) => doc.cardId)).toEqual([cards[0]]);
  });

  test("reads the Polar customer and subscriptions, without their product", async () => {
    const { t } = await setup();
    const customers = await readAll(t, "polar:customers", 1);
    expect(customers.docs).toEqual([{ id: "cus_owner", userId: OWNER }]);
    const subscriptions = await readAll(t, "polar:subscriptions", 1);
    expect(subscriptions.docs.map((doc) => doc.id)).toEqual(["sub_owner"]);
    expect(subscriptions.docs[0]).not.toHaveProperty("product");
    expect(await readAll(t, "polar:customers", 1, OTHER)).toEqual({
      docs: [],
      pages: [0],
    });
  });

  test.each([
    ["a table it doesn't copy", { table: "workflowDispatches", numItems: 1 }],
    ["an inherited property", { table: "constructor", numItems: 1 }],
    ["a page too large", { table: "cards", numItems: 501 }],
    ["an empty page", { table: "cards", numItems: 0 }],
  ])("refuses %s", async (_, { numItems, table }) => {
    const { t } = await setup();
    await expect(
      t.query(internal.accountCopy.readPage, {
        table,
        userId: OWNER,
        cursor: null,
        numItems,
      })
    ).rejects.toThrow(/account_copy_/);
  });
});

describe("accountCopy:readPage through the workflow RPC gateway", () => {
  beforeEach(() => {
    vi.stubEnv("WORKFLOW_RPC_SECRET", SECRET);
    vi.stubEnv("CONVEX_SITE_URL", SITE_URL);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("answers a signed read", async () => {
    const { t } = await setup();
    const body = JSON.stringify({
      kind: "query",
      name: "accountCopy:readPage",
      args: { table: "users", userId: OWNER, cursor: null, numItems: 10 },
    });
    const { headers } = await signWorkflowRpcRequest({
      body,
      convexSiteUrl: SITE_URL,
      secret: SECRET,
    });
    const response = await t.fetch(WORKFLOW_RPC_PATH, {
      body,
      headers,
      method: "POST",
    });
    expect(response.status).toBe(200);
    const envelope = (await response.json()) as WorkflowRpcResponse;
    expect(envelope.ok).toBe(true);
    const value = (envelope as { value: { docs: { email: string }[] } }).value;
    expect(value.docs.map((doc) => doc.email)).toEqual(["owner@example.org"]);
  });
});
