import { describe, expect, test } from "bun:test";
import { parsePublicApiBody as parseZod } from "@teak/shared/publicApiBodies";
import {
  PUBLIC_API_BODIES,
  type PublicApiBodyOperationId,
  parsePublicApiBody,
} from "../src/bodies";

// While the MCP catalog still reads the Zod bodies, both must answer the
// same for every body: the same value, or the same words.

const VALUES: unknown[] = [
  undefined,
  null,
  true,
  0,
  -1,
  1.5,
  42,
  Number.MAX_SAFE_INTEGER + 2,
  "",
  "   ",
  " Reading ",
  "x".repeat(300),
  "design",
  "tag:a",
  "red",
  "blue",
  "smart",
  "manual",
  "image/png",
  "image/svg+xml",
  [],
  [" a ", "a", ""],
  ["card1", "card2"],
  ["x".repeat(65)],
  [1, 2],
  Array.from({ length: 600 }, (_, index) => `c${index}`),
  {},
];

const FIELDS = [
  "name",
  "color",
  "kind",
  "query",
  "autoTags",
  "autoFileQuery",
  "autoFileEnabled",
  "fileName",
  "fileSize",
  "mimeType",
  "bytes",
  "cardIds",
  "fileKey",
  "isFavorited",
  "isPinned",
  "from",
  "to",
  "into",
  "tag",
  "extra",
];

/** Small deterministic bodies: each field alone, and pairs of fields. */
const bodies = function* (): Generator<unknown> {
  yield* [null, [], "body", 1, {}];
  for (const field of FIELDS) {
    for (const value of VALUES) {
      yield { [field]: value };
    }
  }
  let seed = 7;
  const next = (size: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % size;
  };
  for (let index = 0; index < 4000; index += 1) {
    const body: Record<string, unknown> = {};
    const count = 1 + next(3);
    for (let field = 0; field < count; field += 1) {
      body[FIELDS[next(FIELDS.length)] as string] = VALUES[next(VALUES.length)];
    }
    yield body;
  }
};

describe("Effect Schema bodies answer as the Zod bodies did", () => {
  for (const id of Object.keys(
    PUBLIC_API_BODIES
  ) as PublicApiBodyOperationId[]) {
    test(id, () => {
      for (const body of bodies()) {
        const expected = parseZod(id, body);
        const actual = parsePublicApiBody(id, body);
        // Zod's own words for a bad list item ("Invalid input: ...", "Too
        // small: ...") are now the list's message.
        const improved =
          "error" in expected &&
          /^(Invalid input|Too small)/.test(expected.error) &&
          "error" in actual &&
          actual.error.endsWith("must be an array of card ids") === false &&
          /must be an array of/.test(actual.error);
        const listItem =
          "error" in expected &&
          /^(Invalid input|Too small)/.test(expected.error) &&
          "error" in actual &&
          /must be an array of/.test(actual.error);
        if (improved || listItem) {
          continue;
        }
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          expect({ body, actual }).toEqual({ body, actual: expected as never });
        }
      }
    });
  }
});
