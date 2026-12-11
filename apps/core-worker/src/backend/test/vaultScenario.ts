import { Database } from "bun:sqlite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { Effect } from "effect";
import type { StoredDocument } from "../documents/codec";
import { encodeDocument } from "../documents/codec";
import { globalStore } from "../documents/store";
import { codecFor, documentTable } from "../documents/tables";
import * as globalSchema from "../global/schema";
import type { ReadEnv, VaultDb } from "../reads/context";
import type { ReadStores } from "../reads/serve";
import * as vaultSchema from "../vault/schema";
import type { WriteStores } from "../writes/run";
import { CLIENT_ID, USER_ID } from "./authKit";
import { sampleDocument } from "./documents";
import { fakeD1, migratedGlobalDb, putVaultRows, wakeVault } from "./storage";

// One account's data in the backend's storage: documents written into a
// bun:sqlite vault and D1, ready for the reads (src/backend/reads) to run on.

export const TEAK_USER = "teak_reader";
export const OTHER_USER = "teak_someone_else";

let counter = 0;

/** A new document ID: 32 characters of lowercase base32. */
export const newId = () => {
  counter += 1;
  return `k${counter.toString(32).padStart(31, "0")}`;
};

/** A required-fields document of `table`, with `fields` on top. */
export const doc = (
  table: string,
  fields: Record<string, unknown>
): StoredDocument & { _id: string } => {
  const base = sampleDocument(table, "sparse");
  return {
    ...base,
    _id: newId(),
    _creationTime: 1_764_000_000_000 + counter,
    ...fields,
  } as StoredDocument & { _id: string };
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
  /** The values the backend's reads take from its environment. */
  env: ReadEnv;
  /** Writes documents where the copy would: the vault or D1. */
  put: (table: string, documents: StoredDocument[]) => Promise<void>;
  stores: ReadStores;
  /** The same stores with the vault's transactions, for writes. */
  writeStores: WriteStores;
}

/** An empty vault and D1, migrated, with the backend's environment. */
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
  await wakeVault(vaultDb);
  const d1 = fakeD1(migratedGlobalDb());
  const stores: ReadStores = {
    vault: drizzleSqlite(vaultDb, {
      schema: vaultSchema,
    }) as unknown as VaultDb,
    global: drizzleD1(d1, { schema: globalSchema }),
  };
  const put = async (table: string, documents: StoredDocument[]) => {
    const spec = documentTable(table);
    if (!spec) {
      throw new Error(`not a mapped table: ${table}`);
    }
    const rows = documents.map((document) => {
      const encoded = encodeDocument(codecFor(spec), document);
      if ("error" in encoded) {
        throw new Error(`${table}: ${encoded.error}`);
      }
      return encoded.row;
    });
    if (spec.home === "vault") {
      putVaultRows(vaultDb, table, rows);
      return;
    }
    const result = await Effect.runPromise(
      globalStore.write(d1, codecFor(spec), rows)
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

/** `count` cards out of Trash, which the free plan counts. */
export const putActiveCards = (world: Pick<Scenario, "put">, count: number) =>
  world.put(
    "cards",
    Array.from({ length: count }, (_, index) =>
      doc("cards", {
        content: `card ${index}`,
        type: "text",
        createdAt: 1 + index,
        savedAt: 1 + index,
        updatedAt: 1 + index,
      })
    )
  );
