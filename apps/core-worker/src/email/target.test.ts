import { beforeEach, describe, expect, test } from "bun:test";
import type {
  AccountBackend,
  AccountRouteKey,
  AccountRouterService,
} from "@teak/files-protocol";
import { clearAccountRoutes } from "../edge/accountRouteCache";
import {
  fakeDeps,
  fixture,
  json,
  messageOf,
  TEST_ENV,
} from "../test/emailSupport";
import { handleEmail, REJECT_CANT_SAVE } from "./index";
import { AccountMovingError, inboundTarget } from "./target";
import type { InboundAnswer, TeakApiInbound } from "./types";

// Save by email goes to teak-api only where the local stack binds its
// `InboundEmail` entrypoint and asks for it; everywhere else it goes to
// Convex exactly as before.

/** teak-api's entrypoint, answering what each call is given. */
const fakeTeakApi = (
  answers: {
    attachment?: (request: unknown) => InboundAnswer;
    ingest?: (payload: unknown) => InboundAnswer;
  } = {}
) => {
  const ingested: unknown[] = [];
  const finalized: unknown[] = [];
  const inbound: TeakApiInbound = {
    ingest: (payload) => {
      ingested.push(payload);
      return Promise.resolve(
        answers.ingest?.(payload) ?? {
          status: 200,
          body: { receiptKey: null, status: "saved", uploads: [] },
        }
      );
    },
    attachment: (request) => {
      finalized.push(request);
      return Promise.resolve(
        answers.attachment?.(request) ?? {
          status: 200,
          body: { cardId: "card", status: "saved" },
        }
      );
    },
  };
  return { finalized, inbound, ingested };
};

describe("inboundTarget", () => {
  const teakApi = fakeTeakApi().inbound;
  const SENDER = "someone@example.com";
  const routerSaying = (backend: AccountBackend) => {
    const keys: AccountRouteKey[] = [];
    const router: AccountRouterService = {
      fetch: () => Promise.reject(new Error("not used")),
      route: (key) => {
        keys.push(key);
        return Promise.resolve({ backend, known: true, teakUserId: "teak_x" });
      },
    };
    return { keys, router };
  };
  beforeEach(() => clearAccountRoutes());

  test("is Convex by default, and with only one of the two settings", async () => {
    expect((await inboundTarget(TEST_ENV, SENDER))?.kind).toBe("convex");
    expect(
      (await inboundTarget({ ...TEST_ENV, TEAK_API_INBOUND: teakApi }, SENDER))
        ?.kind
    ).toBe("convex");
    expect(
      (
        await inboundTarget(
          { ...TEST_ENV, INBOUND_BACKEND: "teak-api" },
          SENDER
        )
      )?.kind
    ).toBe("convex");
  });

  test("is teak-api with its binding and INBOUND_BACKEND=teak-api", async () => {
    expect(
      (
        await inboundTarget(
          {
            ...TEST_ENV,
            INBOUND_BACKEND: "teak-api",
            TEAK_API_INBOUND: teakApi,
          },
          SENDER
        )
      )?.kind
    ).toBe("teak-api");
    // teak-api needs no Convex settings.
    expect(
      (
        await inboundTarget(
          { INBOUND_BACKEND: "teak-api", TEAK_API_INBOUND: teakApi },
          SENDER
        )
      )?.kind
    ).toBe("teak-api");
  });

  test("follows the sender's account through the routing table", async () => {
    const onCloudflare = routerSaying("cloudflare");
    expect(
      (
        await inboundTarget(
          {
            ...TEST_ENV,
            TEAK_API_EDGE: onCloudflare.router,
            TEAK_API_INBOUND: teakApi,
          },
          SENDER
        )
      )?.kind
    ).toBe("teak-api");
    expect(onCloudflare.keys).toEqual([{ sender: SENDER }]);

    clearAccountRoutes();
    const onConvex = routerSaying("convex");
    expect(
      (
        await inboundTarget(
          {
            ...TEST_ENV,
            TEAK_API_EDGE: onConvex.router,
            TEAK_API_INBOUND: teakApi,
          },
          SENDER
        )
      )?.kind
    ).toBe("convex");

    clearAccountRoutes();
    const moving = routerSaying("moving");
    await expect(
      inboundTarget(
        {
          ...TEST_ENV,
          TEAK_API_EDGE: moving.router,
          TEAK_API_INBOUND: teakApi,
        },
        SENDER
      )
    ).rejects.toBeInstanceOf(AccountMovingError);
  });

  test("is none without either backend", async () => {
    expect(
      await inboundTarget({ INBOUND_EMAIL_DOMAIN: "in.teakvault.com" }, SENDER)
    ).toBe(null);
  });
});

describe("handleEmail on teak-api", () => {
  const env = (inbound: TeakApiInbound) => ({
    ...TEST_ENV,
    INBOUND_BACKEND: "teak-api",
    TEAK_API_INBOUND: inbound,
  });

  test("hands teak-api the payload it would post to Convex, and nothing to Convex", async () => {
    const { message, rejections } = messageOf(fixture("plain.eml"));
    const teakApi = fakeTeakApi();
    const convex = fakeDeps(() => json(200, {}));
    await handleEmail(message, env(teakApi.inbound), convex.deps);

    const posted = fakeDeps(() =>
      json(200, { receiptKey: null, status: "saved", uploads: [] })
    );
    await handleEmail(
      messageOf(fixture("plain.eml")).message,
      TEST_ENV,
      posted.deps
    );

    expect(rejections).toEqual([]);
    expect(convex.requests).toEqual([]);
    expect(teakApi.ingested).toEqual([posted.requests[0]?.body]);
  });

  test("an unknown sender is refused at SMTP", async () => {
    const { message, rejections } = messageOf(fixture("plain.eml"));
    const teakApi = fakeTeakApi({
      ingest: () => ({ status: 404, body: { error: "unknown_sender" } }),
    });
    await handleEmail(
      message,
      env(teakApi.inbound),
      fakeDeps(() => json(200, {})).deps
    );
    expect(rejections).toEqual([REJECT_CANT_SAVE]);
  });

  test("attachments are PUT to the URLs teak-api signed, then finalized there", async () => {
    const { message } = messageOf(fixture("attachments.eml"));
    const upload = (index: number) =>
      `https://files.teakvault.com/__upload/v1/pending-${index}`;
    const teakApi = fakeTeakApi({
      ingest: () => ({
        status: 200,
        body: {
          receiptKey: "teak_user:receipt",
          status: "saved",
          uploads: [0, 1, 2].map((index) => ({
            fileKey: `users/u1/pending/${index}`,
            index,
            uploadUrl: upload(index),
          })),
        },
      }),
    });
    const net = fakeDeps(() => new Response(null, { status: 200 }));
    await handleEmail(message, env(teakApi.inbound), net.deps);

    expect(net.requests.map((request) => request.method)).toEqual([
      "PUT",
      "PUT",
      "PUT",
    ]);
    expect(
      (teakApi.finalized as { index: number }[]).sort(
        (a, b) => a.index - b.index
      )
    ).toEqual([
      {
        fileKey: "users/u1/pending/0",
        index: 0,
        receiptKey: "teak_user:receipt",
        size: 40_960,
        v: 1,
      },
      {
        fileKey: "users/u1/pending/1",
        index: 1,
        receiptKey: "teak_user:receipt",
        size: 3016,
        v: 1,
      },
      {
        fileKey: "users/u1/pending/2",
        index: 2,
        receiptKey: "teak_user:receipt",
        size: 3016,
        v: 1,
      },
    ]);
  });

  test("a teak-api that takes no writes makes the sender retry", async () => {
    const { message } = messageOf(fixture("plain.eml"));
    const teakApi = fakeTeakApi({
      ingest: () => ({ status: 501, body: { error: "not_served" } }),
    });
    await expect(
      handleEmail(
        message,
        env(teakApi.inbound),
        fakeDeps(() => json(200, {})).deps
      )
    ).rejects.toThrow("convex_status_501");
    expect(teakApi.ingested).toHaveLength(3);
  });
});
