import { beforeEach, describe, expect, test } from "bun:test";
import { filesSuccessEnvelope } from "@teak/files-protocol";
import { coreOps } from "../../test/coreOps";
import { type Scenario, scenario, userDoc } from "../../test/vaultScenario";
import { documents, writeApp } from "../../test/writeCalls";
import * as vault from "../../vault/schema";

// The app's search actions: each fills the cache its card query reads from
// the Core Worker and spends the caller's `semanticSearch` token.

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

const core = (matches: { id: string; score: number }[]) => {
  const ops: string[] = [];
  const fetcher = coreOps({
    fetch: (_url: string, init: RequestInit) => {
      ops.push(JSON.parse(String(init.body)).op);
      return Promise.resolve(
        Response.json(filesSuccessEnvelope("test", { matches }))
      );
    },
  });
  return { fetcher, ops };
};

describe("requestSemanticResults", () => {
  test("stores the ranking its card query reads, then answers from it", async () => {
    const cardId = (
      await writeApp(world, "cards:createCard", {
        content: "Hello",
        type: "text",
      })
    ).body as string;
    const vectors = core([{ id: cardId, score: 0.8 }]);
    const ask = () =>
      writeApp(
        world,
        "search/semanticActions:requestSemanticResults",
        { searchQuery: "greetings" },
        { env: { CORE: vectors.fetcher } }
      );
    expect((await ask()).body).toEqual({ outcome: "ok" });
    expect(documents(world, vault.semanticSearchResults)).toMatchObject([
      { ranking: [{ cardId, score: 0.8 }] },
    ]);
    expect(
      documents(world, vault.rateLimits).find(
        (row) => row.name === "semanticSearch"
      )
    ).toMatchObject({ key: "teak_reader", value: 59 });
    expect((await ask()).body).toEqual({ outcome: "ok" });
    expect(vectors.ops).toEqual(["vector-query"]);
  });

  test("skips a search with nothing to mean", async () => {
    const answer = await writeApp(
      world,
      "search/semanticActions:requestSemanticResults",
      { searchQuery: "" }
    );
    expect(answer.body).toEqual({ outcome: "skipped" });
  });
});
