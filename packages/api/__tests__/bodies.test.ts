import { describe, expect, test } from "bun:test";
import {
  PUBLIC_API_OPERATION_IDS,
  publicApiOperationSpec,
} from "@teak/shared/publicApiContract";
import {
  PUBLIC_API_BODIES,
  type PublicApiBodyOperationId,
  parsePublicApiBody,
} from "../src/bodies";

describe("public API request bodies", () => {
  test("every declared body belongs to an operation that reads one", () => {
    const ids = Object.keys(PUBLIC_API_BODIES) as PublicApiBodyOperationId[];
    for (const id of ids) {
      expect(PUBLIC_API_OPERATION_IDS).toContain(id);
      expect(publicApiOperationSpec(id).body).toBe(true);
    }
  });

  test.each([
    [null, "Body must be a JSON object"],
    [[], "Body must be a JSON object"],
    [{ name: "Reading", kind: "smart" }, "A smart folder needs a `query`"],
    [{ name: "Reading", query: "tag:a" }, '`query` needs `kind: "smart"`'],
    [{ name: "   " }, "Name the folder"],
    [{ color: "red" }, "Body must include `name`"],
    [
      { name: "Reading", colour: "red" },
      "Body may include only `name`, `color`, `kind`, `query`, `autoTags`, `autoFileQuery` or `autoFileEnabled`",
    ],
    [
      { name: "Reading", autoFileEnabled: "yes" },
      "`autoFileEnabled` must be true or false",
    ],
  ])("a folder body %j is refused: %s", (body, message) => {
    expect(parsePublicApiBody("createFolder", body)).toEqual({
      error: message,
    });
  });

  test("a folder body's tags are trimmed, without blanks or repeats", () => {
    expect(
      parsePublicApiBody("createFolder", {
        name: "Reading",
        autoTags: [" design ", "design", ""],
      })
    ).toEqual({ body: { name: "Reading", autoTags: ["design"] } });
  });

  test("an update names at least one field", () => {
    expect(parsePublicApiBody("updateFolder", {})).toEqual({
      error:
        "Body must include `name`, `color`, `query`, `autoTags`, `autoFileQuery` or `autoFileEnabled`",
    });
    expect(parsePublicApiBody("updateFolder", { color: null })).toEqual({
      body: { color: null },
    });
  });
});
