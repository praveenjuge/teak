import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { published } from "../helpers/env";
import { expect, test } from "../helpers/test";

test("llms, OpenAPI, and OAuth metadata are fresh", async () => {
  const llmsResponse = await fetch(`${published.siteUrl}/llms.txt`);
  expect(llmsResponse.status).toBe(200);
  const llms = await llmsResponse.text();
  expect(llms).toContain("\n## When to use Teak\n");
  expect(llms).toContain(
    "Use Teak when a person wants to keep knowledge beyond the current conversation"
  );
  const robotsResponse = await fetch(`${published.siteUrl}/robots.txt`);
  expect(robotsResponse.status).toBe(200);
  // The API reference prints signed-in API URLs in its code samples, and
  // Blume's page data holds `/v1/...` path templates and `./public/fonts/...`
  // config paths; Google must not crawl any of them as pages.
  const robots = await robotsResponse.text();
  for (const rule of ["/api/v1/", "/mcp", "/v1", "/*public/fonts/"]) {
    expect(robots).toContain(`\nDisallow: ${rule}\n`);
  }
  expect(
    await fetch(`${published.siteUrl}/agent-readability.json`).then(
      (r) => r.status
    )
  ).toBe(200);
  const spec = await fetch(`${published.apiUrl}/openapi.json`).then(
    (r) => r.json() as any
  );
  for (const path of [
    "/v1/cards",
    "/v1/uploads",
    "/v1/cards/bulk",
    "/v1/tags",
  ]) {
    expect(spec.paths[path], path).toBeTruthy();
  }
  const protectedResource = await fetch(
    `${published.siteUrl}/.well-known/oauth-protected-resource/mcp`
  );
  expect(protectedResource.status).toBe(200);
  expect(await protectedResource.json()).toMatchObject({
    resource: published.mcpUrl,
  });
});

/** Blume's page for an operation: its id in kebab case (`listCards` → `list-cards`). */
const referencePage = (operationId: string) =>
  `${published.siteUrl}/reference/operations/${operationId.replace(
    /[A-Z]/g,
    (letter) => `-${letter.toLowerCase()}`
  )}`;

const LiveSpec = Schema.Struct({
  paths: Schema.Record(
    Schema.String,
    Schema.Record(
      Schema.String,
      Schema.Struct({ operationId: Schema.optional(Schema.String) })
    )
  ),
});

// The docs site builds its API reference from the committed `openapi.json`
// and deploys on its own: this catches a docs deploy that lags the API, so
// an operation the live API documents has no reference page.
test("every operation the live API documents has its reference page", async () => {
  const missing = await Effect.gen(function* () {
    const http = (yield* HttpClient.HttpClient).pipe(
      HttpClient.retryTransient({ times: 2 })
    );
    const spec = yield* http
      .get(`${published.apiUrl}/openapi.json`)
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(LiveSpec))
      );
    const operationIds = Object.values(spec.paths).flatMap((operations) =>
      Object.values(operations).flatMap(({ operationId }) =>
        operationId ? [operationId] : []
      )
    );
    expect(operationIds.length).toBeGreaterThan(50);
    const answers = yield* Effect.forEach(
      operationIds,
      (operationId) =>
        http
          .get(referencePage(operationId), {
            headers: { accept: "text/html" },
          })
          .pipe(
            Effect.map((response) => ({
              operationId,
              ok: response.status === 200,
            })),
            Effect.orElseSucceed(() => ({ operationId, ok: false }))
          ),
      { concurrency: 8 }
    );
    return answers.filter((answer) => !answer.ok).map((a) => a.operationId);
  }).pipe(Effect.provide(FetchHttpClient.layer), Effect.runPromise);
  expect(missing, "operations with no reference page").toEqual([]);
});
