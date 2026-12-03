import type { AppApiFunctionName } from "@teak/convex/shared/appApiContract";
import type { PublicApiOperationId } from "@teak/convex/shared/publicApiContract";
import { sql } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import type { ReadEnv } from "../reads/context";
import { serveWrite } from "../writes/serve";
import { VaultDocs } from "../writes/store";
import { type Scenario, TEAK_USER } from "./vaultScenario";

// Runs ported writes in a test vault the way the routes do: an app API
// mutation for the vault's owner (or no one), and a `/v1` write for it.

export const writeApp = async (
  world: Scenario,
  name: AppApiFunctionName,
  args: unknown = {},
  {
    teakUserId = TEAK_USER,
    env = {},
  }: { teakUserId?: string | null; env?: Partial<ReadEnv> & object } = {}
) => {
  const response = await serveWrite(
    world.writeStores,
    { ...world.env, ...env },
    {
      kind: "app",
      name,
      body: JSON.stringify(args),
      requestUrl: "https://api.teakvault.com/app",
      teakUserId,
    }
  );
  return {
    status: response.status,
    headers: new Headers(response.headers as [string, string][]),
    body: JSON.parse(response.body) as any,
  };
};

export const writeV1 = async (
  world: Scenario,
  operationId: PublicApiOperationId,
  {
    body,
    idempotencyKey = null,
    params = {},
    url = "https://api.teakvault.com/v1",
  }: {
    body?: unknown;
    idempotencyKey?: string | null;
    params?: Record<string, string>;
    url?: string;
  } = {}
) => {
  const response = await serveWrite(world.writeStores, world.env, {
    kind: "v1",
    body: body === undefined ? "" : JSON.stringify(body),
    cardSource: "api",
    idempotencyKey,
    operationId,
    params,
    teakUserId: TEAK_USER,
    url,
  });
  return {
    status: response.status,
    headers: new Headers(response.headers as [string, string][]),
    body: response.body ? (JSON.parse(response.body) as any) : null,
  };
};

/** Every document of a vault table, oldest first. */
export const documents = <D = Record<string, any>>(
  world: Scenario,
  table: SQLiteTable
): D[] => {
  const docs = new VaultDocs(world.writeStores.vault);
  return docs.decode<D>(table, docs.select(table).values());
};

/** The cards whose search row matches an FTS5 query, through the index. */
export const searchHits = (world: Scenario, match: string): string[] =>
  world.writeStores.vault
    .all<{ card_id: string }>(
      sql`SELECT d.card_id FROM card_search_fts f JOIN card_search_documents d ON d.seq = f.rowid WHERE card_search_fts MATCH ${match}`
    )
    .map((row) => row.card_id);
