import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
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
import type { FakeBucket } from "../test/testsupport";
import { createBackend } from "../workflows/backend";
import type { CardProcessingDeps } from "../workflows/cardProcessing/context";
import { opRunnerOf } from "../workflows/filesOps";
import { type AiBackfillMessage, handleAiBackfillBatch } from "./aiBackfill";

interface Outcome {
  acked: boolean;
  retried?: { delaySeconds?: number };
}

const batchOf = (bodies: unknown[], attempts = 1) => {
  const outcomes: Outcome[] = bodies.map(() => ({ acked: false }));
  const batch = {
    messages: bodies.map((body, index) => ({
      ack: () => {
        (outcomes[index] as Outcome).acked = true;
      },
      attempts,
      body,
      id: `m${index}`,
      retry: (options?: { delaySeconds?: number }) => {
        (outcomes[index] as Outcome).retried = options ?? {};
      },
      timestamp: new Date(),
    })),
    queue: "teak-ai-backfill",
  } as unknown as MessageBatch<AiBackfillMessage>;
  return { batch, outcomes };
};

const message = (rev = 1): AiBackfillMessage => ({
  cardId: CARD_ID,
  vault: TEST_VAULT,
  rev,
});

const consume = async (
  card: FakeCard,
  answers: Record<string, OpAnswer>,
  bodies: unknown[] = [message()],
  attempts = 1,
  extra: { bucket?: FakeBucket; deps?: Partial<CardProcessingDeps> } = {}
) => {
  const backend = createCardVault(card);
  const fakes = createFakeOps(answers);
  const env = testEnv(
    extra.bucket ? { BUCKET: extra.bucket as unknown as R2Bucket } : {}
  );
  const { batch, outcomes } = batchOf(bodies, attempts);
  await Effect.runPromise(
    handleAiBackfillBatch(batch, env, {
      backend: createBackend(
        { USER_VAULT: fakeVaults(backend.binding) },
        { vault: TEST_VAULT }
      ),
      filesOp: opRunnerOf(fakes.ops),
      ...noNetwork,
      ...extra.deps,
    })
  );
  return { backend, fakes, outcomes };
};

describe("handleAiBackfillBatch", () => {
  test("generates the card's metadata, guarded by the claimed revision", async () => {
    const card = makeCard({ content: "Backfilled note", type: "text" });
    const { backend, outcomes } = await consume(card, {
      "generate-text-metadata": textMetadataAnswer(["note"]),
    });

    expect(outcomes).toEqual([{ acked: true }]);
    expect(card.aiTags).toEqual(["note"]);
    const save = backend.callsTo("updateCardAI");
    expect(save[0]?.guard).toEqual({ cardId: CARD_ID, rev: 1 });
    expect(backend.callsTo("markStagesInProgress")).toEqual([]);
  });

  test("Workers AI capacity retries the message a minute later per attempt", async () => {
    const card = makeCard({ content: "Busy" });
    const { outcomes } = await consume(
      card,
      {
        "generate-text-metadata": {
          throws: opError("AI_CAPACITY"),
        },
      },
      [message()],
      3
    );
    expect(outcomes).toEqual([
      { acked: false, retried: { delaySeconds: 180 } },
    ]);
  });

  test("a card edited since its claim is dropped without a write", async () => {
    const card = makeCard({ content: "Edited", processingRev: 2 });
    const { backend, outcomes } = await consume(
      card,
      { "generate-text-metadata": textMetadataAnswer() },
      [message(1)]
    );
    expect(outcomes).toEqual([{ acked: true }]);
    expect(card.aiTags).toBeUndefined();
    expect(backend.callsTo("updateCardAI")).toHaveLength(1);
  });

  test("other failures retry on the queue's schedule", async () => {
    const card = makeCard({
      fileKey: "users/x/cards/c/file/a.m4a",
      type: "audio",
    });
    const { outcomes } = await consume(card, {
      "process-audio": {
        throws: new Error("RENDERER_UNAVAILABLE: renderer_busy"),
      },
    });
    expect(outcomes).toEqual([{ acked: false, retried: {} }]);
  });

  test.each([
    ["no vault", { cardId: CARD_ID, rev: 1 }],
    ["an invalid vault", { ...message(), vault: "../other" }],
    ["no revision", { cardId: CARD_ID, vault: TEST_VAULT }],
  ])("drops a message with %s", async (_name, body) => {
    const card = makeCard({ content: "x" });
    const { backend, outcomes } = await consume(card, {}, [body]);
    expect(outcomes).toEqual([{ acked: true }]);
    expect(backend.calls).toEqual([]);
  });
});
