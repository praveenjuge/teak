import {
  PUBLIC_API_OPERATIONS,
  type PublicApiOperationId,
} from "@teak/api/contract";
import { PUBLIC_API_BODIES } from "@teak/api/bodies";
import { TEAK_TOOLS } from "@teak/api/mcp/catalog";
import { runTeakV1Tool } from "@teak/api/mcp/tools";
import { API_OPERATIONS } from "@teak/api/openapi/areas";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Exit, type Schema } from "effect";
import { fakeCore } from "./test/fakeCore";
import { putActiveCards, scenario, userDoc } from "./test/vaultScenario";
import { asUser, documents } from "./test/writeCalls";
import { cards } from "./vault/schema";

/**
 * Input nobody planned for, in every parameter and field of every `/v1`
 * operation and MCP tool, so a new one is checked without a test of its own.
 * Teak may take it or refuse it, but never breaks, and a refusal names a
 * field once.
 */
const TEXTS = [
  "",
  "   ",
  "\u0000",
  "\ud83d",
  "-1",
  "NaN",
  "2026-02-30",
  '"',
  "é".repeat(9000),
];
const VALUES: unknown[] = [...TEXTS, null, true, -1, 1.5, [], [null], {}];

/** What an operation needs before it looks at anything else. */
const NEEDED: Partial<
  Record<
    PublicApiOperationId,
    { body?: object; query?: Record<string, string> }
  >
> = {
  createCard: { body: { content: "A note" } },
  createFolder: { body: { name: "Recipes" } },
  createHighlight: { body: { quote: "A line" } },
  createImport: { body: { fileName: "links.csv", fileSize: 10 } },
  createThumbnailUpload: { body: { fileSize: 10, mimeType: "image/png" } },
  createUpload: {
    body: { fileName: "a.png", fileSize: 10, mimeType: "image/png" },
  },
  listCardChanges: { query: { since: "0" } },
  mergeTags: { body: { from: "one", into: "two" } },
  prepareMultipartUpload: {
    body: { fileName: "a.png", fileSize: 10, fileType: "image/png" },
  },
  renameTag: { body: { from: "one", to: "two" } },
  requestLibraryMeaning: { body: { q: "tea" } },
};

/** These ask WorkOS, Polar or D1 first, which this test hasn't got. */
const ELSEWHERE = new Set<PublicApiOperationId>([
  "createApiKey",
  "createCheckout",
  "listSessions",
]);

const ids = (
  Object.keys(PUBLIC_API_OPERATIONS) as PublicApiOperationId[]
).filter(
  (id) =>
    PUBLIC_API_OPERATIONS[id].path.startsWith("/v1/") && !ELSEWHERE.has(id)
);
const fieldsOf = (schema: unknown): string[] =>
  Object.keys((schema as Schema.Struct<Schema.Struct.Fields>)?.fields ?? {});
const queryOf = (id: PublicApiOperationId) =>
  fieldsOf((API_OPERATIONS[id] as { query?: unknown }).query);
const bodyOf = (id: PublicApiOperationId) =>
  fieldsOf(
    (PUBLIC_API_BODIES as Partial<Record<string, unknown>>)[id] ??
      (API_OPERATIONS[id] as { body?: unknown }).body
  );

/** One vault for the whole file, with cards: making one takes longest. */
const library = Effect.runSync(
  Effect.cached(
    Effect.gen(function* () {
      const world = yield* scenario();
      world.env = fakeCore(() => world).env();
      yield* world.put("users", [userDoc()]);
      yield* putActiveCards(world, 3);
      const [card] = documents<{ id: string }>(world, cards);
      return { cardId: card?.id ?? "none", world };
    })
  )
);

const cases = (id: PublicApiOperationId) => [
  ...queryOf(id).flatMap((name) =>
    TEXTS.map((value) => ({ input: { query: { [name]: value } }, name, value }))
  ),
  ...bodyOf(id).flatMap((name) =>
    VALUES.map((value) => ({ input: { body: { [name]: value } }, name, value }))
  ),
];

describe("bad input to /v1", () => {
  for (const id of ids) {
    it.effect(id, () =>
      Effect.gen(function* () {
        const { cardId, world } = yield* library;
        const keys = PUBLIC_API_OPERATIONS[id].path.matchAll(/\{(\w+)\}/g);
        const params = Object.fromEntries(
          [...keys].map(([, key]) => [key, key === "cardId" ? cardId : "none"])
        );
        const needed = NEEDED[id];
        const wrong: string[] = [];
        for (const { input, name, value } of cases(id)) {
          const exit = yield* Effect.exit(
            asUser(world, id, {
              body:
                "body" in input
                  ? { ...needed?.body, ...input.body }
                  : needed?.body,
              params,
              query: { ...needed?.query, ...("query" in input && input.query) },
            })
          );
          const said = `${name}: ${JSON.stringify(value).slice(0, 40)}`;
          if (Exit.isFailure(exit)) {
            wrong.push(`${said} threw ${String(exit.cause)}`);
            continue;
          }
          const { body, status } = exit.value;
          const error = String(body?.error ?? "");
          if (
            status >= 500 ||
            (status >= 400 && !error) ||
            error.split(`\`${name}\``).length > 2
          ) {
            wrong.push(`${said} answered ${status}: ${error}`);
          }
        }
        expect(wrong).toEqual([]);
      })
    );
  }
});

describe("an argument no MCP tool takes", () => {
  for (const { name } of TEAK_TOOLS) {
    it.effect(name, () =>
      Effect.gen(function* () {
        const answer = yield* runTeakV1Tool(name, { notAnArgument: 1 }, () =>
          Effect.die("The tool ran.")
        );
        expect(answer.isError).toBe(true);
        expect(answer.content[0]?.text.split("`notAnArgument`").length).toBe(2);
      })
    );
  }
});
