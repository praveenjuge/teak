import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { getDocumentSize, type Value } from "convex/values";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { doc, scenario, TEAK_USER } from "../../test/vaultScenario";
import * as vaultSchema from "../../vault/schema";
import type { VaultDb } from "../context";
import { previewFolderRule } from "./rulePreview";

// The preview stops reading cards at Convex's 4 MiB page budget
// (`maximumBytesRead`), so a library of large cards is never read whole.

test("reads cards only until the 4 MiB budget is reached", async () => {
  const world = await scenario();
  const big = Array.from({ length: 300 }, (_, index) =>
    doc("cards", {
      userId: TEAK_USER,
      type: "text",
      content: `citrus ${"x".repeat(20_000)}`,
      createdAt: index,
      savedAt: index,
      updatedAt: index,
    })
  );
  await world.put("cards", big);
  const size = getDocumentSize(big[0] as Record<string, Value>);
  const counted = Math.ceil((4 * 1024 * 1024) / size);

  // How far into the cards each query reads: its limit plus its offset.
  let furthest = 0;
  const client = (world.stores.vault as unknown as { $client: Database })
    .$client;
  const vault = drizzle(client, {
    schema: vaultSchema,
    logger: {
      logQuery: (query, params) => {
        if (!(query.includes('from "cards"') && query.includes("limit ?"))) {
          return;
        }
        const [limit, offset] = query.includes("offset ?")
          ? (params.slice(-2) as number[])
          : [params.at(-1) as number, 0];
        furthest = Math.max(furthest, limit + offset);
      },
    },
  }) as unknown as VaultDb;

  expect(previewFolderRule({ teakUserId: TEAK_USER, vault }, "citrus")).toEqual(
    { matches: counted, capped: true }
  );
  expect(counted).toBeLessThan(big.length);
  expect(furthest).toBeLessThan(big.length);
});
