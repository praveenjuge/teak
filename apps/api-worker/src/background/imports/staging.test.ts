import { describe, expect, test } from "bun:test";
import { FREE_TIER_LIMIT } from "@teak/convex/shared/constants";
import {
  call,
  cards,
  deletedKeys,
  items,
  jobs,
  NOW,
  outbox,
  setUpImportWorld,
  stagedJob,
  value,
  write,
} from "../../test/importsKit";
import { doc, TEAK_USER } from "../../test/vaultScenario";
import { documents } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { completeRun } from "../dispatch";
import { importUserKeyPrefix } from "./constants";
import { markCancelRequested, queueImportWorkflow } from "./jobs";

// The import Workflow's calls through teak-api's gateway (`dataImport.ts`,
// `import/sourceVersion.ts`, `import/staging.ts`) and the `import` outbox
// kind's failure (`import/workflowRun.ts`), as Convex answers them.

const kit = setUpImportWorld();

describe("the Workflow's gateway calls", () => {
  test("getWorkflowJob, bind and setPhase answer as Convex does", async () => {
    const jobId = await stagedJob({ status: "queued" });
    expect(
      value(await call("query", "dataImport:getWorkflowJob", { jobId }))
    ).toEqual({
      userId: TEAK_USER,
      mode: "bookmarks",
      status: "queued",
      sourceKey: expect.any(String),
      fileSize: 100,
      cancelRequested: false,
      createdCount: 0,
      skippedCount: 0,
      failedCount: 0,
      userKeyPrefix: importUserKeyPrefix(kit.world.env, TEAK_USER),
      stagedItems: { pages: 0, parts: 0, cursor: 0, part: 1, offset: 0 },
    });
    expect(
      value(
        await call("mutation", "import/sourceVersion:bind", {
          jobId,
          sourceEtag: "v1",
        })
      )
    ).toBe("v1");
    const changed = await call("mutation", "import/sourceVersion:bind", {
      jobId,
      sourceEtag: "v2",
    });
    expect(changed).toEqual({
      ok: false,
      error: { message: "source_changed" },
    });
    expect(
      value(
        await call("mutation", "dataImport:setPhase", {
          jobId,
          status: "parsing",
          phase: "Reading the file",
        })
      )
    ).toEqual({ canceled: false });
    expect(jobs()[0]).toMatchObject({
      sourceEtag: "v1",
      status: "parsing",
      phase: "Reading the file",
      startedAt: NOW,
    });
    await write((ctx) => markCancelRequested(ctx, jobId));
    expect(
      value(
        await call("mutation", "dataImport:setPhase", {
          jobId,
          status: "importing",
          phase: "Importing",
        })
      )
    ).toEqual({ canceled: true });
    expect(
      await call("query", "dataImport:getWorkflowJob", { jobId: "bad" })
    ).toMatchObject({ ok: false });
  });

  test("source pages are counted in order, and a replay changes nothing", async () => {
    const jobId = await stagedJob();
    const page = (page: number, cursor: number, nextCursor: number | null) =>
      call("mutation", "import/staging:recordPage", {
        jobId,
        page,
        cursor,
        nextCursor,
        parts: 2,
        parsed: 10,
        skipped: 1,
        failed: 2,
      });
    expect((await page(1, 0, 100)).ok).toBe(true);
    expect((await page(1, 0, 100)).ok).toBe(true);
    expect(await page(3, 100, null)).toEqual({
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
    expect((await page(2, 100, null)).ok).toBe(true);
    expect(jobs()[0]?.stagedItems).toMatchObject({
      pages: 2,
      parts: 4,
      cursor: null,
    });
  });

  test("failed items are stored once and read back for the report a page at a time", async () => {
    const jobId = await stagedJob();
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
      call("mutation", "import/staging:recordFailures", {
        jobId,
        items: [failure(4), failure(1), failure(2)],
      });
    expect(value(await record())).toBeNull();
    expect(value(await record())).toBeNull();
    expect(items()).toHaveLength(3);
    expect(items()[0]).toMatchObject({
      jobId,
      userId: TEAK_USER,
      status: "failed",
      failureCode: "INVALID_ITEM",
    });
    expect(items()[0]?.highlights).toBeUndefined();

    const read = (cursor: string | null) =>
      call("query", "dataImport:getFailureReportRows", {
        jobId,
        cursor,
        limit: 2,
      }).then((answer) => value(answer));
    const first = await read(null);
    expect(first.isDone).toBe(false);
    expect(first.page.map((row: any) => row.sourceIndex)).toEqual([1, 2]);
    const second = await read(first.continueCursor);
    expect(second.isDone).toBe(true);
    expect(second.page.map((row: any) => row.sourceIndex)).toEqual([4]);
    expect(second.page[0]).toMatchObject({
      content: "Item 4",
      failureReason: "Bad link",
      _id: expect.any(String),
    });
  });

  test("a batch makes cards, skips duplicates, files folders and pins, and moves the job on", async () => {
    const jobId = await stagedJob({ mode: "archive" });
    const existing = doc("cards", {
      userId: TEAK_USER,
      type: "link",
      content: "https://saved.example.com/",
      url: "https://saved.example.com/",
      urlKey: "saved.example.com/",
      createdAt: 1,
      updatedAt: 1,
    });
    await kit.world.put("cards", [existing]);
    const prefix = importUserKeyPrefix(kit.world.env, TEAK_USER);
    const extracted = `${prefix}/import-${jobId}/item-2/file/a.png`;
    const batch = {
      jobId,
      from: { part: 1, offset: 0 },
      part: 1,
      offset: 0,
      items: [
        {
          sourceIndex: 0,
          type: "link",
          content: "https://new.example.com/",
          url: "https://new.example.com/",
          tags: ["read"],
          folders: ["Reading", "reading"],
          metadataTitle: "A new page",
          isFavorited: true,
          importedCreatedAt: 1000,
          importedSavedAt: 500,
          importedCompletedAt: 2000,
          importedPinPosition: 3,
          highlights: [{ quote: "  a line  ", note: "why" }],
        },
        {
          sourceIndex: 1,
          type: "link",
          content: "https://saved.example.com/",
          url: "https://saved.example.com/",
        },
        {
          sourceIndex: 2,
          type: "image",
          content: "",
          fileName: "a.png",
          extractedFileKey: extracted,
          failureCode: "FILE_EXTRACT_FAILED",
          failureReason: "Couldn't extract",
        },
        {
          sourceIndex: 3,
          type: "text",
          content: "A note",
          isArchived: true,
          folders: ["Reading"],
        },
      ],
    };
    expect(
      value(await call("mutation", "import/staging:createBatch", batch))
    ).toEqual({ limitReached: false });
    expect(jobs()[0]).toMatchObject({
      processedCount: 4,
      createdCount: 2,
      skippedCount: 1,
      failedCount: 1,
      stagedItems: { part: 1, offset: 4 },
    });
    const folders = documents(kit.world, vault.folders);
    expect(folders).toEqual([
      expect.objectContaining({ name: "Reading", kind: "manual" }),
    ]);
    const made = cards().filter((card) => card._id !== existing._id);
    expect(made).toHaveLength(2);
    const link = made.find((card) => card.type === "link");
    expect(link).toMatchObject({
      url: "https://new.example.com/",
      tags: ["read"],
      folderIds: [folders[0]?._id],
      metadataTitle: "A new page",
      metadataTitleEdited: true,
      isFavorited: true,
      createdAt: 1000,
      savedAt: 1000,
      completedAt: 2000,
      pinPosition: 3,
      hasHighlights: true,
      highlightCount: 1,
    });
    const note = made.find((card) => card.type === "text");
    expect(note).toMatchObject({
      isArchived: true,
      archivedAt: NOW,
      folderIds: [folders[0]?._id],
    });
    expect(note?.pinPosition).toBeUndefined();
    expect(note?.metadataTitle).toBeUndefined();
    expect(documents(kit.world, vault.highlights)).toEqual([
      expect.objectContaining({
        cardId: link?._id,
        quote: "a line",
        note: "why",
        unanchored: true,
        source: "import",
      }),
    ]);
    expect(items()).toEqual([
      expect.objectContaining({
        sourceIndex: 2,
        status: "failed",
        failureCode: "FILE_EXTRACT_FAILED",
      }),
    ]);
    expect(deletedKeys()).toEqual([extracted]);

    // A replay of the same batch starts nowhere the job is.
    expect(
      value(await call("mutation", "import/staging:createBatch", batch))
    ).toEqual({ limitReached: false });
    expect(cards()).toHaveLength(3);
  });

  test("a batch waits out the card rate limit where it stopped", async () => {
    const jobId = await stagedJob();
    await write((ctx) =>
      ctx.docs.insert(vault.rateLimits, {
        name: "cardCreation",
        key: TEAK_USER,
        ts: NOW,
        value: 0,
      })
    );
    const result = value(
      await call("mutation", "import/staging:createBatch", {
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
  });

  test("a batch stops at the free plan's limit and reports it", async () => {
    const jobId = await stagedJob();
    await kit.world.put("userCardUsage", [
      doc("userCardUsage", {
        userId: TEAK_USER,
        activeCardCount: FREE_TIER_LIMIT,
        isCountExact: true,
        isSaturated: true,
        updatedAt: 1,
      }),
    ]);
    const result = value(
      await call("mutation", "import/staging:createBatch", {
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
    expect(cards()).toEqual([]);
  });

  test("finishJob ends the job and clears its upload", async () => {
    const jobId = await stagedJob({
      uploadId: "upload-1",
      completionClaim: { token: "t", expiresAt: NOW + 1000 },
    });
    expect(
      value(
        await call("mutation", "dataImport:finishJob", {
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
    expect(job?.uploadId).toBeUndefined();
    expect(job?.completionClaim).toBeUndefined();
  });

  test("a Workflow that dies fails its job and deletes the parts it staged", async () => {
    const jobId = await stagedJob({
      stagedItems: { pages: 1, parts: 2, cursor: null, part: 1, offset: 0 },
    });
    const instanceId = await write((ctx) => queueImportWorkflow(ctx, jobId));
    await write((ctx) =>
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
  });
});
