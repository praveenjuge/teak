import { Database } from "bun:sqlite";
import type { Homes } from "../convex/query";
import type { ConvexDocument } from "../copy/codec";
import { encodeDocument } from "../copy/codec";
import { globalStore } from "../copy/store";
import { codecFor, copySpec } from "../copy/tables";
import { d1Runner } from "../reads/serve";
import { CLIENT_ID, USER_ID } from "./authKit";
import { convexDocument } from "./convexDocuments";
import { fakeD1, migratedGlobalDb, wakeVault } from "./storage";

// One account's data in teak-api's storage, as the account copy leaves it:
// Convex documents written into a bun:sqlite vault and D1, ready for the
// read runtime (src/convex) to run Convex's functions on.

export const TEAK_USER = "teak_reader";
export const OTHER_USER = "teak_someone_else";

let counter = 0;

/** A Convex-shaped document ID: 32 characters of lowercase base32. */
export const convexId = () => {
  counter += 1;
  return `k${counter.toString(32).padStart(31, "0")}`;
};

/** A required-fields document of `table`, with `fields` on top. */
export const doc = (
  table: string,
  fields: Record<string, unknown>
): ConvexDocument & { _id: string } => {
  const base = convexDocument(table, "sparse");
  return {
    ...base,
    _id: convexId(),
    _creationTime: 1_764_000_000_000 + counter,
    ...fields,
  } as ConvexDocument & { _id: string };
};

/** The user row a session resolves to. */
export const userDoc = (overrides: Record<string, unknown> = {}) =>
  doc("users", {
    teakUserId: TEAK_USER,
    identityOrigin: "workos",
    email: "reader@example.com",
    emailVerified: true,
    workosUserId: USER_ID,
    ...overrides,
  });

export interface Scenario {
  /** D1 `teak-global`, as a binding. */
  d1: D1Database;
  homes: Homes;
  /** Writes documents where the copy would: the vault or D1. */
  put: (table: string, documents: ConvexDocument[]) => Promise<void>;
}

/** An empty vault and D1, migrated, and process.env as teak-api runs. */
export const scenario = async (): Promise<Scenario> => {
  process.env.WORKOS_CLIENT_ID = CLIENT_ID;
  process.env.FILES_BASE ??= "https://files.example.test";
  for (const surface of ["CLI", "RAYCAST", "CHROME", "FIREFOX"]) {
    process.env[`WORKOS_CONNECT_${surface}_CLIENT_ID`] ??=
      `client_01TEAKAPI${surface}CONNECT`;
  }
  process.env.FILES_SIGNING_SECRET ??= "test-signing-secret-0123456789abcdef";
  const vaultDb = new Database(":memory:");
  const vault = await wakeVault(vaultDb);
  const d1 = fakeD1(migratedGlobalDb());
  const homes: Homes = {
    vault: {
      allSync: (sql, params) => vaultDb.query(sql).all(...params) as never,
      all: async (sql, params) => vaultDb.query(sql).all(...params) as never,
    },
    global: d1Runner(d1),
  };
  const put = async (table: string, documents: ConvexDocument[]) => {
    const spec = copySpec(table);
    if (!spec) {
      throw new Error(`not a copied table: ${table}`);
    }
    const rows = documents.map((document) => {
      const encoded = encodeDocument(codecFor(spec), document);
      if ("error" in encoded) {
        throw new Error(`${table}: ${encoded.error}`);
      }
      return encoded.row;
    });
    if (spec.home === "vault") {
      const result = vault.copyWrite(table, rows);
      if (result.failed.length) {
        throw new Error(JSON.stringify(result.failed));
      }
      return;
    }
    await globalStore.write(
      d1,
      { codec: codecFor(spec), userId: TEAK_USER, where: spec.scope.where },
      rows
    );
  };
  return { d1, homes, put };
};
