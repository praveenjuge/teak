import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { handleAppApiRequest } from "../../appApi/http";
import { mockActionCtx } from "../helpers/convex.test-utils";

const errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
afterEach(() => errorSpy.mockClear());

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

describe("POST /app/<module>/<name>", () => {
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

  test("answer 400 for arguments the validator refused", async () => {
    expect(
      await failWith(
        new Error(
          "ArgumentValidationError: Object is missing the required field `id`."
        )
      )
    ).toMatchObject({ status: 400, body: { code: "INVALID_INPUT" } });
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
