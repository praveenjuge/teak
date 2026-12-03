import { Database } from "bun:sqlite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import type { ConvexDocument } from "../copy/codec";
import { encodeDocument } from "../copy/codec";
import { globalStore } from "../copy/store";
import { codecFor, copySpec } from "../copy/tables";
import * as globalSchema from "../global/schema";
import type { ReadEnv, VaultDb } from "../reads/context";
import type { ReadStores } from "../reads/serve";
import * as vaultSchema from "../vault/schema";
import type { WriteStores } from "../writes/run";
import { CLIENT_ID, USER_ID } from "./authKit";
import { convexDocument } from "./convexDocuments";
import { fakeD1, migratedGlobalDb, wakeVault } from "./storage";

// One account's data in teak-api's storage, as the account copy leaves it:
// Convex documents written into a bun:sqlite vault and D1, ready for the
// reads (src/reads) to run on.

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
  /** The values teak-api's reads take from its environment. */
  env: ReadEnv;
  /** Writes documents where the copy would: the vault or D1. */
  put: (table: string, documents: ConvexDocument[]) => Promise<void>;
  stores: ReadStores;
  /** The same stores with the vault's transactions, for writes. */
  writeStores: WriteStores;
}

/** An empty vault and D1, migrated, with teak-api's environment. */
export const scenario = async (): Promise<Scenario> => {
  const env: ReadEnv = {
    WORKOS_CLIENT_ID: CLIENT_ID,
    FILES_BASE: "https://files.example.test",
    FILES_SIGNING_SECRET: "test-signing-secret-0123456789abcdef",
    WORKOS_CONNECT_CLI_CLIENT_ID: "client_01TEAKAPICLICONNECT",
    WORKOS_CONNECT_RAYCAST_CLIENT_ID: "client_01TEAKAPIRAYCASTCONNECT",
    WORKOS_CONNECT_CHROME_CLIENT_ID: "client_01TEAKAPICHROMECONNECT",
    WORKOS_CONNECT_FIREFOX_CLIENT_ID: "client_01TEAKAPIFIREFOXCONNECT",
  };
  const vaultDb = new Database(":memory:");
  const vault = await wakeVault(vaultDb);
  const d1 = fakeD1(migratedGlobalDb());
  const stores: ReadStores = {
    vault: drizzleSqlite(vaultDb, {
      schema: vaultSchema,
    }) as unknown as VaultDb,
    global: drizzleD1(d1, { schema: globalSchema }),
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
    const result = await globalStore.write(
      d1,
      { codec: codecFor(spec), userId: TEAK_USER, where: spec.scope.where },
      rows
    );
    if (result.failed.length) {
      throw new Error(JSON.stringify(result.failed));
    }
  };
  const writeStores: WriteStores = {
    ...stores,
    // bun:sqlite nests a transaction as a savepoint, as the vault's
    // `transactionSync` does.
    transactionSync: (fn) => vaultDb.transaction(fn)(),
  };
  return { d1, env, put, stores, writeStores };
};
