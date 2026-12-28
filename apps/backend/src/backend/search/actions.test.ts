import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { filesSuccessEnvelope } from "../../protocol";
import { coreOps } from "../test/coreOps";
import { type Scenario, scenario, userDoc } from "../test/vaultScenario";
import { asUser, documents } from "../test/writeCalls";
import * as vault from "../vault/schema";

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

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
  it.live("stores the ranking its card query reads, then answers from it", () =>
    Effect.gen(function* () {
      const cardId = (yield* asUser(world, "createCard", {
        body: { content: "Hello" },
      })).body.cardId as string;
      const vectors = core([{ id: cardId, score: 0.8 }]);
      const ask = () =>
        asUser(world, "requestLibraryMeaning", {
          body: { q: "greetings" },
          env: { CORE: vectors.fetcher },
        });
      expect((yield* ask()).body).toEqual({ outcome: "ok" });
      expect(documents(world, vault.semanticSearchResults)).toMatchObject([
        { ranking: [{ cardId, score: 0.8 }] },
      ]);
      expect(
        documents(world, vault.rateLimits).find(
          (row) => row.name === "semanticSearch"
        )
      ).toMatchObject({ key: "teak_reader", value: 59 });
      expect((yield* ask()).body).toEqual({ outcome: "ok" });
      expect(vectors.ops).toEqual(["vector-query"]);
    })
  );

  it.live("skips a search with nothing to mean", () =>
    Effect.gen(function* () {
      const answer = yield* asUser(world, "requestLibraryMeaning", {
        body: { q: "" },
      });
      expect(answer.body).toEqual({ outcome: "skipped" });
    })
  );
});
