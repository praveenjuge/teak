import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { appApiV1, handleAppApiRequest } from "../../appApi/http";
import http from "../../http";
import { publicApiV1 } from "../../publicApi/http/router";
import { mockActionCtx } from "../helpers/convex.test-utils";

const errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
const warnSpy = spyOn(console, "warn").mockImplementation(() => undefined);
afterEach(() => {
  errorSpy.mockClear();
  warnSpy.mockClear();
});

const ORIGIN = "https://example.convex.site";

const post = (path: string, body?: string, method = "POST") =>
  new Request(`${ORIGIN}${path}`, {
    method,
    body,
    headers: {
      Authorization: "Bearer session.jwt.token",
      "Content-Type": "application/json",
    },
  });

const ctxWith = (run: ReturnType<typeof mock>) =>
  mockActionCtx({ runQuery: run, runMutation: run, runAction: run });

const callOf = (run: ReturnType<typeof mock>) => {
  const [ref, args] = run.mock.calls[0] ?? [];
  return { name: getFunctionName(ref), args };
};

describe("the HTTP router", () => {
  test.each(["POST", "GET", "OPTIONS", "DELETE"] as const)(
    "sends %s /app/... to the app API",
    (method) => {
      expect(http.lookup("/app/cards/getCard", method)?.[0]).toBe(appApiV1);
      expect(http.lookup("/app/anything/else", method)?.[0]).toBe(appApiV1);
    }
  );

  test("leaves /v1 to the public API", () => {
    expect(http.lookup("/v1/cards", "GET")?.[0]).toBe(publicApiV1);
  });
});

describe("POST /app/{module}/{name}", () => {
  test("runs a query with the body as its arguments", async () => {
    const runQuery = mock().mockResolvedValue({ _id: "card_1", content: "hi" });
    const ctx = mockActionCtx({ runQuery });

    const response = await handleAppApiRequest(
      ctx,
      post("/app/cards/getCard", JSON.stringify({ id: "card_1" }))
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ _id: "card_1", content: "hi" });
    expect(callOf(runQuery)).toEqual({
      name: "cards:getCard",
      args: { id: "card_1" },
    });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("X-Request-Id")).toBeTruthy();
  });

  test("runs mutations and actions by their kind", async () => {
    const runMutation = mock().mockResolvedValue("card_2");
    const runAction = mock().mockResolvedValue(null);
    const ctx = mockActionCtx({ runMutation, runAction });

    await handleAppApiRequest(
      ctx,
      post("/app/cards/createCard", JSON.stringify({ content: "note" }))
    );
    await handleAppApiRequest(
      ctx,
      post("/app/card/linkCheck/checkCardLinkForOpen", "{}")
    );

    expect(callOf(runMutation).name).toBe("cards:createCard");
    expect(callOf(runAction).name).toBe("card/linkCheck:checkCardLinkForOpen");
  });

  test("takes an empty body as no arguments and answers null for nothing", async () => {
    const run = mock().mockResolvedValue(undefined);

    const response = await handleAppApiRequest(
      ctxWith(run),
      post("/app/auth/getAuthMode")
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
    expect(callOf(run).args).toEqual({});
  });

  test("speaks Convex's JSON for values JSON has no type for", async () => {
    const run = mock().mockResolvedValue({ count: 5n });

    const response = await handleAppApiRequest(
      ctxWith(run),
      post(
        "/app/cards/getCards",
        JSON.stringify({ limit: { $integer: "BQAAAAAAAAA=" } })
      )
    );

    expect(callOf(run).args).toEqual({ limit: 5n });
    expect(await response.json()).toEqual({
      count: { $integer: "BQAAAAAAAAA=" },
    });
  });

  test.each([
    ["not JSON", "{"],
    ["an array", "[1]"],
    ["null", "null"],
    ["a number in Convex's encoding", '{"$integer":"BQAAAAAAAAA="}'],
  ])("refuses a body that is %s", async (_label, body) => {
    const run = mock();

    const response = await handleAppApiRequest(
      ctxWith(run),
      post("/app/cards/getCard", body)
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_INPUT" });
    expect(run).not.toHaveBeenCalled();
  });

  test("answers 404 for a function the apps don't call", async () => {
    const run = mock();

    const response = await handleAppApiRequest(
      ctxWith(run),
      post("/app/admin/deleteEverything", "{}")
    );

    expect(response.status).toBe(404);
    expect(run).not.toHaveBeenCalled();
  });

  test("answers 405 for another method, and preflights", async () => {
    const run = mock();

    const get = await handleAppApiRequest(
      ctxWith(run),
      post("/app/cards/getCard", undefined, "GET")
    );
    const preflight = await handleAppApiRequest(
      ctxWith(run),
      post("/app/cards/getCard", undefined, "OPTIONS")
    );

    expect(get.status).toBe(405);
    expect(get.headers.get("Allow")).toBe("POST, OPTIONS");
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain(
      "Authorization"
    );
    expect(run).not.toHaveBeenCalled();
  });
});

describe("errors", () => {
  const failWith = async (error: unknown) => {
    const response = await handleAppApiRequest(
      ctxWith(mock().mockRejectedValue(error)),
      post("/app/cards/getCard", "{}")
    );
    return { status: response.status, body: await response.json() };
  };

  test("keep a ConvexError's code and data", async () => {
    expect(
      await failWith(
        new ConvexError({
          code: "UNAUTHENTICATED",
          message: "User must be authenticated",
        })
      )
    ).toEqual({
      status: 401,
      body: {
        code: "UNAUTHENTICATED",
        error: "User must be authenticated",
        data: {
          code: "UNAUTHENTICATED",
          message: "User must be authenticated",
        },
      },
    });
    expect(
      await failWith(new ConvexError({ code: "NOT_FOUND", message: "Gone" }))
    ).toMatchObject({ status: 404, body: { code: "NOT_FOUND" } });
    expect(
      await failWith(new ConvexError({ code: "RATE_LIMITED", retryAt: 1 }))
    ).toMatchObject({ status: 429, body: { data: { retryAt: 1 } } });
  });

  test("tell a rate-limited caller when to retry", async () => {
    const response = await handleAppApiRequest(
      ctxWith(
        mock().mockRejectedValue(
          new ConvexError({
            code: "RATE_LIMITED",
            retryAt: Date.now() + 30_000,
          })
        )
      ),
      post("/app/cards/getCard", "{}")
    );

    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(25);
    expect(response.headers.get("RateLimit-Reset")).toBe(
      response.headers.get("Retry-After")
    );
  });

  test("answer 400 for a ConvexError with a message of its own", async () => {
    expect(await failWith(new ConvexError("Card not found"))).toEqual({
      status: 400,
      body: {
        code: "BAD_REQUEST",
        error: "Card not found",
        data: "Card not found",
      },
    });
  });

  test("answer 400 for arguments the validator refused, and log only why", async () => {
    const message =
      'ArgumentValidationError: Object is missing the required field `id`.\n\nObject: {secret: "s3cr3t"}\nValidator: v.object({id: v.id("cards")})';
    expect(await failWith(new Error(message))).toMatchObject({
      status: 400,
      body: { code: "INVALID_INPUT" },
    });
    expect(warnSpy).toHaveBeenCalledWith("[appApi] arguments refused", {
      function: "cards:getCard",
      error:
        "ArgumentValidationError: Object is missing the required field `id`.",
    });
  });

  test("answer 400 for a cursor Convex can't read", async () => {
    expect(
      await failWith(
        new ConvexError({
          isConvexSystemError: true,
          paginationError: "InvalidCursor",
        })
      )
    ).toEqual({
      status: 400,
      body: {
        code: "INVALID_CURSOR",
        error: "The pagination cursor is invalid",
      },
    });
  });

  test("answer a write conflict with a retryable 503", async () => {
    expect(
      await failWith(
        new Error(
          'Documents read from or written to the "cards" table changed while this mutation was being run and on every subsequent retry.'
        )
      )
    ).toMatchObject({ status: 503, body: { code: "SERVICE_UNAVAILABLE" } });
  });

  test("hide anything else behind a logged 500", async () => {
    expect(await failWith(new Error("boom"))).toEqual({
      status: 500,
      body: { code: "INTERNAL_ERROR", error: "Something went wrong" },
    });
    expect(errorSpy).toHaveBeenCalledWith("[appApi] function failed", {
      function: "cards:getCard",
      error: "boom",
    });
  });
});
