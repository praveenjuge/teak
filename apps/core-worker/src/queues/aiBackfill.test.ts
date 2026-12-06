import { describe, expect, test } from "bun:test";
import {
  CARD_ID,
  createCardGateway,
  createFakeOps,
  type FakeCard,
  makeCard,
  noNetwork,
  type OpAnswer,
  testEnv,
  textMetadataAnswer,
} from "../test/cardProcessingKit";
import { fakeVaults, TEST_VAULT } from "../test/fakeGateway";
import { opError } from "../test/opsHarness";
import type { FakeBucket } from "../test/testsupport";
import { createWorkflowRpc } from "../workflowRpc";
import type { CardProcessingDeps } from "../workflows/cardProcessing/context";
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
  const gateway = createCardGateway(card);
  const fakes = createFakeOps(answers);
  const env = testEnv(
    extra.bucket ? { BUCKET: extra.bucket as unknown as R2Bucket } : {}
  );
  const { batch, outcomes } = batchOf(bodies, attempts);
  await handleAiBackfillBatch(batch, env, {
    gateway: createWorkflowRpc(
      { USER_VAULT: fakeVaults(gateway.binding.call) },
      { vault: TEST_VAULT }
    ),
    filesOp: fakes.ops,
    ...noNetwork,
    ...extra.deps,
  });
  return { gateway, fakes, outcomes };
};

describe("handleAiBackfillBatch", () => {
  test("generates the card's metadata, guarded by the claimed revision", async () => {
    const card = makeCard({ content: "Backfilled note", type: "text" });
    const { gateway, outcomes } = await consume(card, {
      "generate-text-metadata": textMetadataAnswer(["note"]),
    });

    expect(outcomes).toEqual([{ acked: true }]);
    expect(card.aiTags).toEqual(["note"]);
    const save = gateway.callsTo("workflows/aiMetadata/mutations:updateCardAI");
    expect(save[0]?.guard).toEqual({ cardId: CARD_ID, rev: 1 });
    expect(gateway.callsTo("card/processingRpc:markStagesInProgress")).toEqual(
      []
    );
  });

  test("Workers AI capacity retries the message a minute later per attempt", async () => {
    const card = makeCard({ content: "Busy" });
    const { outcomes } = await consume(
      card,
      {
        "generate-text-metadata": {
          throws: opError("AI_CAPACITY", { status: 429 }),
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
    const { gateway, outcomes } = await consume(
      card,
      { "generate-text-metadata": textMetadataAnswer() },
      [message(1)]
    );
    expect(outcomes).toEqual([{ acked: true }]);
    expect(card.aiTags).toBeUndefined();
    expect(
      gateway.callsTo("workflows/aiMetadata/mutations:updateCardAI")
    ).toHaveLength(1);
  });

  test("other failures retry on the queue's schedule", async () => {
    const card = makeCard({
      fileKey: "users/x/cards/c/file/a.m4a",
      type: "audio",
    });
    const { outcomes } = await consume(card, {
      "process-audio": {
        throws: new Error("files_worker_error:RENDERER_UNAVAILABLE:503:r"),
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
    const { gateway, outcomes } = await consume(card, {}, [body]);
    expect(outcomes).toEqual([{ acked: true }]);
    expect(gateway.calls).toEqual([]);
  });
});
