import { WORKFLOW_INSTANCE_MISSING } from "@teak/shared/files/cardProcessing";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { FilesOp } from "../../ops/ops";
import {
  CARD_ID,
  createCardVault,
  createFakeOps,
  makeCard,
  type OpAnswer,
  runStep,
  testDeps,
  testEnv,
  textMetadataAnswer,
} from "../../test/cardProcessingKit";
import { TEST_VAULT } from "../../test/fakeVault";
import { runQuickCard } from "./quick";

const NO_DECISION: OpAnswer = {
  data: { decision: null, model: "@cf/cloudflare/clef-flash", version: 2 },
};

const setup = (
  answers: Partial<Record<FilesOp, OpAnswer | (() => OpAnswer)>>,
  { rev = 1 }: { rev?: number } = {}
) => {
  const card = makeCard({ content: "Some text" });
  const backend = createCardVault(card);
  const ops = createFakeOps(answers);
  const env = testEnv();
  const run = () =>
    runStep(
      runQuickCard(
        env,
        {
          instanceId: `card-${CARD_ID}-${rev}`,
          params: { cardId: CARD_ID, rev, vault: TEST_VAULT },
        },
        testDeps(env, backend.binding, ops.ops)
      )
    );
  const reports = () =>
    backend.callsTo("completeDispatch").map((entry) => entry.args);
  return { backend, card, ops, reports, run };
};

const HANDED_BACK = [
  { error: WORKFLOW_INSTANCE_MISSING, status: "errored" as const },
];

describe("quick card run", () => {
  it.live("classifies and describes a text card, then reports it done", () =>
    Effect.gen(function* () {
      const { card, reports, run } = setup({
        "decide-card-type": NO_DECISION,
        "generate-text-metadata": textMetadataAnswer(["note"]),
      });
      yield* Effect.promise(run);
      expect(card.aiTags).toEqual(["note"]);
      expect(card.processingStatus?.metadata?.status).toBe("completed");
      expect(reports()).toMatchObject([{ status: "complete" }]);
    })
  );

  it.live("hands over a card AI couldn't describe, still pending", () =>
    Effect.gen(function* () {
      const { card, reports, run } = setup({
        "decide-card-type": NO_DECISION,
        "generate-text-metadata": () => {
          throw new Error("AI is down");
        },
      });
      yield* Effect.promise(run);
      expect(card.processingStatus?.metadata?.status).not.toBe("failed");
      expect(reports()).toMatchObject(HANDED_BACK);
    })
  );

  it.live("leaves a card a newer save replaced", () =>
    Effect.gen(function* () {
      const { backend, reports, run } = setup({}, { rev: 7 });
      yield* Effect.promise(run);
      expect(backend.stageWrites).toEqual([]);
      expect(reports()).toMatchObject([{ status: "complete" }]);
    })
  );
});
