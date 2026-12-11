import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { eventually, scopedCard, until, V1, withAccount } from "../effect";
import { expect } from "../helpers/test";

// The Workflows behind a save: card processing tags and summarizes a note
// (and starts over when it's edited), and an export builds a ZIP.

const suite = withAccount("background-work");

type Stages = Record<string, { status?: string } | undefined>;

/** The card's processing stages, as `/v1` reports them. */
const stagesOf = (card: { processingStatus?: unknown }): Stages =>
  (card.processingStatus ?? {}) as Stages;

const settledStages = (stages: Stages) =>
  Object.values(stages).every(
    (stage) => stage?.status === "completed" || stage?.status === "failed"
  );

const readCard = (cardId: string) =>
  Effect.gen(function* () {
    const v1 = yield* V1;
    return yield* v1.call("getCard", { params: { cardId } });
  });

suite.test(
  "a new note is classified, tagged and summarized by the card-processing workflow",
  Effect.gen(function* () {
    const marker = `lighthouse${Date.now()}`;
    const { cardId } = yield* scopedCard({
      payload: {
        content: `${marker} keepers maintain coastal beacons through winter storms`,
      },
    });
    yield* eventually(
      "the note's processing",
      Effect.map(readCard(cardId), (card) => {
        expect(stagesOf(card).metadata?.status).toBe("completed");
        expect(card.aiTags).toContain(marker.toLowerCase());
        expect(card.aiSummary).toContain(marker);
        expect(settledStages(stagesOf(card))).toBe(true);
      }),
      { maxInterval: "2 seconds", timeout: "60 seconds" }
    );
  })
);

suite.test(
  "editing a note replaces its processing run, so only the newer content is summarized",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const { cardId } = yield* scopedCard({
      payload: { content: `orchard${Date.now()} pruning notes` },
    });
    const newer = `harbor${Date.now()}`;
    yield* v1.call("updateCard", {
      params: { cardId },
      payload: { content: `${newer} tide tables for sailing` },
    });
    yield* eventually(
      "the edited note's processing",
      Effect.map(readCard(cardId), (card) => {
        expect(stagesOf(card).metadata?.status).toBe("completed");
        expect(card.aiSummary).toContain(newer);
        expect(card.aiTags).toContain(newer.toLowerCase());
      }),
      { maxInterval: "2 seconds", timeout: "90 seconds" }
    );
  })
);

suite.test(
  "an export workflow builds a downloadable archive",
  Effect.gen(function* () {
    const v1 = yield* V1;
    const started = yield* v1.send("POST", "/v1/exports");
    expect(started.status).toBe(202);
    const { job } = yield* until(
      "the export",
      v1.call("getLatestExport", {}),
      (latest) => latest.job?.status === "ready" && !!latest.job.downloadUrl,
      { maxInterval: "2 seconds", timeout: "120 seconds" }
    );
    // The signed URL is the local Core Worker's own origin.
    const archive = yield* HttpClient.get(job?.downloadUrl as string).pipe(
      Effect.provide(FetchHttpClient.layer)
    );
    expect(archive.status).toBe(200);
    const bytes = new Uint8Array(yield* archive.arrayBuffer);
    // A ZIP starts with the local file header signature "PK\x03\x04".
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  })
);
