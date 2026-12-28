import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { completeRun } from "../../../backend/background/dispatch";
import {
  call,
  cards,
  deletedKeys,
  items,
  jobs,
  NOW,
  outbox,
  sessions,
  setUpImportWorld,
  stagedJob,
  value,
  write,
} from "../../../backend/test/importsKit";
import { putActiveCards, TEAK_USER } from "../../../backend/test/vaultScenario";
import * as vault from "../../../backend/vault/schema";
import { importUserKeyPrefix } from "./constants";
import { queueImportWorkflow } from "./jobs";

const kit = setUpImportWorld();

describe("the Workflow's vault calls", () => {
  it.live(
    "source pages are counted in order, and a replay changes nothing",
    () =>
      Effect.gen(function* () {
        const jobId = yield* stagedJob();
        const page = (
          page: number,
          cursor: number,
          nextCursor: number | null
        ) =>
          call("recordImportPage", {
            jobId,
            page,
            cursor,
            nextCursor,
            parts: 2,
            parsed: 10,
            skipped: 1,
            failed: 2,
          });
        expect((yield* page(1, 0, 100)).ok).toBe(true);
        expect((yield* page(1, 0, 100)).ok).toBe(true);
        expect(yield* page(3, 100, null)).toEqual({
          ok: false,
          error: { message: "staged_page_out_of_order" },
        });
        expect(jobs()[0]).toMatchObject({
          parsedCount: 10,
          processedCount: 3,
          skippedCount: 1,
          failedCount: 2,
          stagedItems: { pages: 1, parts: 2, cursor: 100, part: 1, offset: 0 },
        });
        expect((yield* page(2, 100, null)).ok).toBe(true);
        expect(jobs()[0]?.stagedItems).toMatchObject({
          pages: 2,
          parts: 4,
          cursor: null,
        });
      })
  );

  it.live(
    "failed items are stored once and read back for the report a page at a time",
    () =>
      Effect.gen(function* () {
        const jobId = yield* stagedJob();
        const failure = (sourceIndex: number) => ({
          sourceIndex,
          type: "link",
          content: `Item ${sourceIndex}`,
          url: `https://example.com/${sourceIndex}`,
          highlights: [{ quote: "dropped" }],
          failureCode: "INVALID_ITEM",
          failureReason: "Bad link",
        });
        const record = () =>
          call("recordImportFailures", {
            jobId,
            items: [failure(4), failure(1), failure(2)],
          });
        expect(value(yield* record())).toBeNull();
        expect(value(yield* record())).toBeNull();
        expect(items()).toHaveLength(3);
        expect(items()[0]).toMatchObject({
          jobId,
          status: "failed",
          failureCode: "INVALID_ITEM",
        });
        expect(items()[0]?.highlights).toBeUndefined();

        const read = (cursor: string | null) =>
          Effect.promise(() =>
            Effect.runPromise(
              call("getFailureReportRows", {
                jobId,
                cursor,
                limit: 2,
              })
            ).then((answer) => value(answer))
          );
        const first = yield* read(null);
        expect(first.isDone).toBe(false);
        expect(first.page.map((row: any) => row.sourceIndex)).toEqual([1, 2]);
        const second = yield* read(first.continueCursor);
        expect(second.isDone).toBe(true);
        expect(second.page.map((row: any) => row.sourceIndex)).toEqual([4]);
        expect(second.page[0]).toMatchObject({
          content: "Item 4",
          failureReason: "Bad link",
          id: expect.any(String),
        });
      })
  );

  it.live("a batch waits out the card rate limit where it stopped", () =>
    Effect.gen(function* () {
      const jobId = yield* stagedJob();
      yield* write((ctx) =>
        ctx.docs.insert(vault.rateLimits, {
          name: "cardCreation",
          key: TEAK_USER,
          ts: NOW,
          value: 0,
        })
      );
      const result = value(
        yield* call("createImportBatch", {
          jobId,
          from: { part: 1, offset: 0 },
          part: 1,
          offset: 0,
          items: [
            { sourceIndex: 0, type: "text", content: "One" },
            { sourceIndex: 1, type: "text", content: "Two" },
          ],
        })
      );
      expect(result).toEqual({ limitReached: false, retryAt: NOW + 2000 });
      expect(jobs()[0]).toMatchObject({
        phase: "Waiting for card rate limit",
        processedCount: 0,
        stagedItems: { part: 1, offset: 0 },
      });
      expect(cards()).toEqual([]);
    })
  );

  it.live("a batch stops at the free plan's limit and reports it", () =>
    Effect.gen(function* () {
      const jobId = yield* stagedJob();
      yield* putActiveCards(kit.world, FREE_TIER_LIMIT);
      const result = value(
        yield* call("createImportBatch", {
          jobId,
          from: { part: 1, offset: 0 },
          part: 2,
          offset: 5,
          items: [
            { sourceIndex: 0, type: "text", content: "One" },
            { sourceIndex: 1, type: "text", content: "Two" },
          ],
        })
      );
      expect(result).toEqual({ limitReached: true });
      expect(jobs()[0]).toMatchObject({
        failedCount: 1,
        processedCount: 1,
        stagedItems: { part: 2, offset: 6 },
      });
      expect(items()).toEqual([
        expect.objectContaining({
          sourceIndex: 0,
          failureCode: "CARD_LIMIT_REACHED",
        }),
      ]);
      expect(
        outbox().some(
          (row) =>
            row.kind === "analyticsEvent" &&
            (row.params as { event: string }).event === "card_limit_reached"
        )
      ).toBe(true);
      expect(cards()).toHaveLength(FREE_TIER_LIMIT);
    })
  );

  it.live("finishJob ends the job and its upload session", () =>
    Effect.gen(function* () {
      const jobId = yield* stagedJob({
        status: "uploading",
        completionClaim: { token: "t", expiresAt: NOW + 1000 },
      });
      yield* write((ctx) =>
        ctx.docs.insert(vault.fileUploadSessions, {
          importJobId: jobId,
          sourceKey: "source",
          uploadId: "upload-1",
          fileName: "bookmarks.html",
          fileSize: 100,
          fileType: "text/html",
          fileLastModified: 1,
          partSize: 100,
          parts: [],
          status: "uploading",
          expiresAt: NOW + 1000,
          createdAt: NOW,
          updatedAt: NOW,
        })
      );
      expect(sessions()).toHaveLength(1);
      expect(
        value(
          yield* call("finishImportJob", {
            jobId,
            status: "failed",
            failureClass: "Bad file",
          })
        )
      ).toBeNull();
      const job = jobs()[0];
      expect(job).toMatchObject({
        status: "failed",
        phase: "Import failed",
        failureClass: "Bad file",
        completedAt: NOW,
      });
      expect(job?.completionClaim).toBeUndefined();
      expect(sessions()).toEqual([]);
    })
  );

  it.live(
    "a Workflow that dies fails its job and deletes the parts it staged",
    () =>
      Effect.gen(function* () {
        const jobId = yield* stagedJob({
          stagedItems: { pages: 1, parts: 2, cursor: null, part: 1, offset: 0 },
        });
        const instanceId = yield* write((ctx) =>
          queueImportWorkflow(ctx, jobId)
        );
        yield* write((ctx) =>
          completeRun(ctx, { error: "boom", instanceId, status: "errored" })
        );
        expect(jobs()[0]).toMatchObject({
          status: "failed",
          failureClass: "import_workflow_failed",
        });
        const prefix = importUserKeyPrefix(kit.world.env, TEAK_USER);
        expect(deletedKeys()).toEqual([
          `${prefix}/imports/${jobId}/staged/1.json`,
          `${prefix}/imports/${jobId}/staged/2.json`,
        ]);
        expect(outbox().find((row) => row.kind === "import")).toMatchObject({
          state: "failed",
          error: "boom",
        });
      })
  );
});
