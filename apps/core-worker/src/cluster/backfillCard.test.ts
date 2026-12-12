import { describe, expect, test } from "bun:test";
import { Cause, Effect, Exit } from "effect";
import {
  CARD_ID,
  createCardVault,
  createFakeOps,
  type FakeCard,
  makeCard,
  noNetwork,
  type OpAnswer,
  testEnv,
  textMetadataAnswer,
} from "../test/cardProcessingKit";
import { fakeVaults, TEST_VAULT } from "../test/fakeVault";
import { opError } from "../test/opsHarness";
import { createBackend } from "../workflows/backend";
import { isAiProviderCapacityError } from "../workflows/cardProcessing/aiMetadata";
import { isSuperseded } from "../workflows/errors";
import { opRunnerOf } from "../workflows/filesOps";
import { laneOutcomeOf } from "./aiBackfill";
import { backfillCard } from "./backfillCard";

const backfill = async (
  card: FakeCard,
  answers: Record<string, OpAnswer>,
  rev = 1
) => {
  const backend = createCardVault(card);
  const fakes = createFakeOps(answers);
  const exit = await Effect.runPromiseExit(
    backfillCard(
      testEnv(),
      { cardId: CARD_ID, rev, vault: TEST_VAULT },
      {
        backend: createBackend(
          { USER_VAULT: fakeVaults(backend.binding) },
          { vault: TEST_VAULT }
        ),
        filesOp: opRunnerOf(fakes.ops),
        ...noNetwork,
      }
    )
  );
  const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
  const lane = Exit.isFailure(exit) ? laneOutcomeOf(exit.cause) : undefined;
  return { backend, exit, failure, lane };
};

describe("backfillCard", () => {
  test("generates the card's metadata, guarded by the claimed revision", async () => {
    const card = makeCard({ content: "Backfilled note", type: "text" });
    const { backend, exit } = await backfill(card, {
      "generate-text-metadata": textMetadataAnswer(["note"]),
    });

    expect(Exit.isSuccess(exit)).toBe(true);
    expect(card.aiTags).toEqual(["note"]);
    const save = backend.callsTo("updateCardAI");
    expect(save[0]?.guard).toEqual({ cardId: CARD_ID, rev: 1 });
    expect(backend.callsTo("markStagesInProgress")).toEqual([]);
  });

  test("busy Workers AI fails as a capacity error, for the lane to wait on", async () => {
    const card = makeCard({ content: "Busy" });
    const { failure, lane } = await backfill(card, {
      "generate-text-metadata": { throws: opError("AI_CAPACITY") },
    });
    expect(isAiProviderCapacityError(failure)).toBe(true);
    expect(lane).toEqual({ _tag: "Busy" });
  });

  test("a card edited since its claim fails as superseded, without a write", async () => {
    const card = makeCard({ content: "Edited", processingRev: 2 });
    const { backend, failure, lane } = await backfill(
      card,
      { "generate-text-metadata": textMetadataAnswer() },
      1
    );
    expect(isSuperseded(failure)).toBe(true);
    expect(lane).toEqual({ _tag: "Dropped" });
    expect(card.aiTags).toBeUndefined();
    expect(backend.callsTo("updateCardAI")).toHaveLength(1);
  });
});
