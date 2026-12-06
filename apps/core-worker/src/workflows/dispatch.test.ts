import { afterEach, describe, expect, test } from "bun:test";
import {
  buildWorkflowDispatchSigningPayload,
  hmacSha256Hex,
  sha256Hex,
} from "@teak/files-protocol";
import { workflowRpcSecret } from "../convexRpc";
import { fakeConvexEnv, TEST_CONVEX_SITE_URL } from "../test/fakeConvex";
import {
  dispatchItems,
  type ObjectDeletionMessage,
  runDispatch,
} from "./dispatch";

const fileKey = "users/u1/cards/c1/file/a.png";

const signed = async (
  items: unknown[],
  options: { convexSiteUrl?: string; secretFor?: string } = {}
) => {
  const convexSiteUrl = options.convexSiteUrl ?? TEST_CONVEX_SITE_URL;
  const secret = await workflowRpcSecret(
    {
      ...fakeConvexEnv,
      CONVEX_SITE_URLS: `${TEST_CONVEX_SITE_URL},https://dev.convex.site`,
    },
    options.secretFor ?? convexSiteUrl
  );
  const expiresAt = String(Math.floor(Date.now() / 1000) + 60);
  const signature = await hmacSha256Hex(
    secret ?? "",
    buildWorkflowDispatchSigningPayload({
      convexSiteUrl,
      expiresAt,
      itemsSha256: await sha256Hex(JSON.stringify(items)),
    })
  );
  return { convexSiteUrl, expiresAt, items, signature };
};

const fakeWorkflow = (
  options: {
    errors?: Array<{ code: number; index: number; message: string }>;
    statuses?: Record<string, string>;
  } = {}
) => {
  const created: Array<{ id: string; params: unknown }> = [];
  const terminated: string[] = [];
  const binding = {
    createBatch: (batch: {
      instances: Array<{ id: string; params: unknown }>;
    }) => {
      created.push(...batch.instances);
      return Promise.resolve({ created: [], errors: options.errors ?? [] });
    },
    get: (id: string) => {
      const status = options.statuses?.[id];
      if (!status) {
        return Promise.reject(new Error("instance.not_found"));
      }
      return Promise.resolve({
        status: () => Promise.resolve({ status }),
        terminate: () => {
          terminated.push(id);
          return Promise.resolve();
        },
      });
    },
  };
  return { binding: binding as unknown as Workflow, created, terminated };
};

const fakeQueue = (fail = false) => {
  const sent: ObjectDeletionMessage[] = [];
  const queue = {
    sendBatch: (messages: Array<{ body: ObjectDeletionMessage }>) => {
      if (fail) {
        return Promise.reject(new Error("queue_down"));
      }
      sent.push(...messages.map((message) => message.body));
      return Promise.resolve();
    },
  };
  return { queue: queue as unknown as Queue<ObjectDeletionMessage>, sent };
};

describe("dispatchItems for a teak-api vault", () => {
  test("starts runs that call back the vault, not a Convex deployment", async () => {
    const cards = fakeWorkflow();
    const result = await dispatchItems(
      { ...fakeConvexEnv, CARD_PROCESSING: cards.binding },
      [
        {
          id: "card-abc-2",
          params: { cardId: "abc", rev: 2 },
          type: "workflow",
          workflow: "card-processing",
        },
      ],
      { vault: "teak_user_1" }
    );
    expect(result.results).toEqual([{ index: 0, ok: true }]);
    expect(cards.created).toEqual([
      {
        id: "card-abc-2",
        params: { cardId: "abc", rev: 2, vault: "teak_user_1" },
      },
    ]);
  });
});

describe("runDispatch", () => {
  test("refuses a deployment this Worker doesn't serve", async () => {
    await expect(
      runDispatch(
        fakeConvexEnv,
        await signed([{ keys: [fileKey], type: "delete-objects" }], {
          convexSiteUrl: "https://elsewhere.convex.site",
        })
      )
    ).rejects.toThrow("invalid_convex_site_url");
  });

  test("refuses work for one deployment signed by another", async () => {
    const queue = fakeQueue();
    const env = {
      ...fakeConvexEnv,
      CONVEX_SITE_URLS: `${TEST_CONVEX_SITE_URL},https://dev.convex.site`,
      OBJECT_DELETIONS: queue.queue,
    };
    await expect(
      runDispatch(
        env,
        await signed([{ keys: [fileKey], type: "delete-objects" }], {
          secretFor: "https://dev.convex.site",
        })
      )
    ).rejects.toThrow("invalid_dispatch_proof");
    const unsigned = await signed([
      { keys: [fileKey], type: "delete-objects" },
    ]);
    await expect(
      runDispatch(env, { ...unsigned, signature: undefined })
    ).rejects.toThrow("invalid_dispatch_proof");
    await expect(
      runDispatch(env, {
        ...unsigned,
        items: [{ keys: [`dev/${fileKey}`], type: "delete-objects" }],
      })
    ).rejects.toThrow("invalid_dispatch_proof");
    await expect(
      runDispatch(env, unsigned, Date.now() + 10 * 60 * 1000)
    ).rejects.toThrow("invalid_dispatch_proof");
    expect(queue.sent).toEqual([]);
  });
});

describe("runDispatch analytics events", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const posthog = (statuses: number[] = []) => {
    const requests: Array<{ body: unknown; url: string }> = [];
    globalThis.fetch = ((url: string, init: RequestInit) => {
      requests.push({ body: JSON.parse(String(init.body)), url });
      return Promise.resolve(
        new Response("{}", { status: statuses.shift() ?? 200 })
      );
    }) as unknown as typeof fetch;
    return requests;
  };

  const signedUp = {
    appVersion: "abc123def456",
    distinctId: "teak_u1",
    event: "user_signed_up",
    properties: { source: "auth", surface: "backend" },
    set: { email: "a@example.com", plan: "free" },
    timestamp: "2026-10-19T10:00:00.000Z",
    type: "analytics-event",
    uuid: "0b0f6d2e-55d3-4c3f-9a51-3a0e4f2d8c11",
  };

  test("sends a dispatch's events to PostHog under their own ids", async () => {
    const requests = posthog();
    const pending: Promise<unknown>[] = [];
    await runDispatch(
      { ...fakeConvexEnv, POSTHOG_PROJECT_TOKEN: "phc_test" },
      await signed([signedUp]),
      Date.now(),
      { waitUntil: (promise) => pending.push(promise) }
    );
    await Promise.all(pending);
    expect(requests).toMatchObject([
      {
        body: { batch: [{ distinct_id: "teak_u1", uuid: signedUp.uuid }] },
        url: "https://us.i.posthog.com/batch/",
      },
    ]);
  });

  test("refuses malformed events and sends none of them", async () => {
    const requests = posthog();
    const result = await runDispatch(
      { ...fakeConvexEnv, POSTHOG_PROJECT_TOKEN: "phc_test" },
      await signed([
        { ...signedUp, uuid: "not-a-uuid" },
        { ...signedUp, event: "$exception" },
      ])
    );
    expect(result.results.map((entry) => entry.error)).toEqual(
      Array.from({ length: 2 }, () => "invalid_item")
    );
    expect(requests).toEqual([]);
  });
});
