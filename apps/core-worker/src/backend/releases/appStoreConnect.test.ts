import { spyOn } from "bun:test";
import { createHmac } from "node:crypto";
import {
  afterEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { createApp } from "../app";
import type { Env } from "../env";
import { CLIENT_ID } from "../test/authKit";

// `POST /app-store-connect/events` through the app: a version state change
// Apple signed starts Apple Release Status on GitHub.

const SECRET = "asc_webhook_test_secret";
const TOKEN = "github_pat_test";
const app = createApp();

const env = (extra: Partial<Env> = {}) =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    APP_STORE_CONNECT_WEBHOOK_SECRET: SECRET,
    GITHUB_RELEASE_DISPATCH_TOKEN: TOKEN,
    ...extra,
  }) as unknown as Env;

const stateChange = {
  data: {
    type: "appStoreVersionAppVersionStateUpdated",
    id: "7c813492-9516-4c79-903e-224effdd57ac",
    version: 1,
    attributes: {
      newValue: "READY_FOR_DISTRIBUTION",
      oldValue: "PENDING_DEVELOPER_RELEASE",
      timestamp: "2026-12-08T05:00:52.745Z",
    },
    relationships: {
      instance: { data: { type: "appStoreVersions", id: "ad7e6298" } },
    },
  },
};

const deliver = Effect.fnUntraced(function* (
  payload: unknown,
  {
    secret = SECRET,
    signature,
    extra = {},
  }: { extra?: Partial<Env>; secret?: string; signature?: string } = {}
) {
  const body = JSON.stringify(payload);
  const signed = `hmacsha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  return yield* Effect.promise(() =>
    app.fetch(
      new Request("https://teak-api.test/app-store-connect/events", {
        method: "POST",
        headers: { "x-apple-signature": signature ?? signed },
        body,
      }),
      env(extra)
    )
  );
});

let github: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const answerGitHub = (status: number) => {
  github = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status })
  );
};

afterEach(() => github?.mockRestore());

describe("POST /app-store-connect/events", () => {
  it.live("Apple's documented example signature verifies", () =>
    Effect.gen(function* () {
      // From "Configuring and parsing App Store Connect API webhook notifications".
      const header =
        "hmacsha256=7f062172b01cb00b53ca068614674a3d982a34062a0f5d37687d5e3377e54657";
      answerGitHub(204);
      const answer = yield* Effect.promise(() =>
        app.fetch(
          new Request("https://teak-api.test/app-store-connect/events", {
            method: "POST",
            headers: { "x-apple-signature": header },
            body: "Hello, World!",
          }),
          env({ APP_STORE_CONNECT_WEBHOOK_SECRET: "This is my secret" })
        )
      );
      expect(answer.status).toBe(200);
      expect(github).not.toHaveBeenCalled();
    })
  );

  it.live("a version state change starts Apple Release Status on main", () =>
    Effect.gen(function* () {
      answerGitHub(204);
      const answer = yield* deliver(stateChange);
      expect(answer.status).toBe(202);
      expect(github).toHaveBeenCalledTimes(1);
      const [url, init] = github.mock.calls[0] as [URL | string, RequestInit];
      expect(String(url)).toBe(
        "https://api.github.com/repos/praveenjuge/teak/actions/workflows/apple-release-status.yml/dispatches"
      );
      expect(new Headers(init.headers).get("Authorization")).toBe(
        `Bearer ${TOKEN}`
      );
      expect(
        JSON.parse(new TextDecoder().decode(init.body as Uint8Array))
      ).toEqual({
        ref: "main",
        inputs: { dry_run: false, source: "app-store-connect" },
      });
    })
  );

  it.live("a ping or another event is acknowledged without a dispatch", () =>
    Effect.gen(function* () {
      answerGitHub(204);
      const answer = yield* deliver({ data: { type: "webhookPingCreated" } });
      expect(answer.status).toBe(200);
      expect(github).not.toHaveBeenCalled();
    })
  );

  it.live("a wrong or missing signature is refused", () =>
    Effect.gen(function* () {
      answerGitHub(204);
      expect((yield* deliver(stateChange, { secret: "other" })).status).toBe(
        403
      );
      expect((yield* deliver(stateChange, { signature: "" })).status).toBe(403);
      expect(
        (yield* deliver(stateChange, { signature: "sha256=00" })).status
      ).toBe(403);
      expect(github).not.toHaveBeenCalled();
    })
  );

  it.live("a failed dispatch answers 502, so Apple delivers again", () =>
    Effect.gen(function* () {
      answerGitHub(401);
      expect((yield* deliver(stateChange)).status).toBe(502);
    })
  );

  it.live("without its secrets the route doesn't exist", () =>
    Effect.gen(function* () {
      answerGitHub(204);
      const answer = yield* deliver(stateChange, {
        extra: { GITHUB_RELEASE_DISPATCH_TOKEN: undefined },
      });
      expect(answer.status).toBe(404);
      expect(github).not.toHaveBeenCalled();
    })
  );
});
