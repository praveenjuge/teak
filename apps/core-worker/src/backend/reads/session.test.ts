import { test } from "bun:test";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { encodeDocument } from "../documents/codec";
import { codecFor, documentTable } from "../documents/tables";
import { fakeD1, migratedGlobalDb, testGlobal } from "../test/storage";
import { doc, TEAK_USER } from "../test/vaultScenario";
import { resolveSessionOwner } from "./session";

// Which Teak user a session's WorkOS user resolves to, from D1 `users`: one
// row, not deleted or being deleted, with a verified address.

const WORKOS_USER = "user_01OWNERCHECK";

const resolveWith = (rows: Record<string, unknown>[], emailVerified = true) => {
  const sqlite = migratedGlobalDb();
  const spec = documentTable("users");
  if (!spec) {
    throw new Error("users isn't copied");
  }
  for (const fields of rows) {
    const encoded = encodeDocument(
      codecFor(spec),
      doc("users", {
        teakUserId: TEAK_USER,
        email: "owner@example.com",
        emailVerified: true,
        workosUserId: WORKOS_USER,
        ...fields,
      })
    );
    if ("error" in encoded) {
      throw new Error(encoded.error);
    }
    const names = Object.keys(encoded.row);
    sqlite
      .query(
        `INSERT INTO users (${names.map((name) => `"${name}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`
      )
      .run(...(Object.values(encoded.row) as (string | number | null)[]));
  }
  return resolveSessionOwner(
    testGlobal(fakeD1(sqlite)),
    WORKOS_USER,
    emailVerified
  );
};

describe("resolveSessionOwner", () => {
  it.live("resolves the one owner of a verified session", () =>
    Effect.gen(function* () {
      expect(yield* resolveWith([{}])).toEqual({
        status: "ok",
        teakUserId: TEAK_USER,
      });
    })
  );

  test.each([
    ["missing_mapping", [], true],
    ["duplicate_mapping", [{}, { teakUserId: "teak_twin" }], true],
    ["deleted_user", [{ deletedAt: 1 }], true],
    ["workos_deleted_user", [{ workosDeletedAt: 1 }], true],
    ["deleting_user", [{ deletionStartedAt: 1 }], true],
    ["verify_email", [{ emailVerified: false }], true],
    ["verify_email", [{}], false],
  ] as const)("denies %s", (reason, rows, emailVerified) =>
    Effect.runPromise(
      Effect.gen(function* () {
        expect(
          yield* resolveWith(
            rows as unknown as Record<string, unknown>[],
            emailVerified
          )
        ).toEqual({ status: "denied", reason });
      })
    )
  );
});
