import { describe, expect, test } from "bun:test";
import type { FilesOp } from "../../opSpecs";
import {
  CARD_ID,
  createCardGateway,
  createFakeOps,
  type FakeCard,
  makeCard,
  type OpAnswer,
  testDeps,
  testEnv,
  testJob,
  USER_ID,
} from "../../test/cardProcessingKit";
import { captureScreenshotStep } from "./screenshot";

const URL_ = "https://example.com/article";
const PAGE: OpAnswer = {
  data: {
    charset: "utf-8",
    fetched: true,
    htmlGzipBase64: "H4sIAAAAAAAAA7PJMLTzSM3JyVcozy/KSQEAqZ/2YREAAAA=",
    pageUrl: URL_,
    selectors: [],
    source: "static",
  },
};
const CAPTURED_BYTES = 84_210;
const CAPTURED: OpAnswer = {
  data: { height: 900, storedBytes: CAPTURED_BYTES, width: 1440 },
};
const linkCard = (preview: Record<string, unknown> = {}) =>
  makeCard({
    metadata: { linkPreview: { status: "success", ...preview } },
    type: "link",
    url: URL_,
  });

const setup = (
  card: FakeCard,
  answers: Partial<
    Record<FilesOp, OpAnswer | ((params: Record<string, unknown>) => OpAnswer)>
  >,
  handlers: Parameters<typeof createCardGateway>[1] = {},
  { refresh = false }: { refresh?: boolean } = {}
) => {
  const gateway = createCardGateway(card, handlers);
  const fakes = createFakeOps(answers);
  const env = testEnv();
  const job = {
    ...testJob(env, testDeps(env, gateway.binding, fakes.ops)),
    ...(refresh ? { refresh } : {}),
  };
  const history = () =>
    gateway.stageWrites
      .filter((write) => write.stage === "screenshot")
      .map((write) => write.status);
  return {
    capture: (attempt = 1, options?: { lastAttempt?: boolean }) =>
      captureScreenshotStep(job, attempt, options),
    card,
    gateway,
    fakes,
    history,
  };
};

describe("screenshot", () => {
  test("renders the cached page, stores it, and completes the stage", async () => {
    const { capture, gateway, fakes, history } = setup(linkCard(), {
      "capture-screenshot": CAPTURED,
      "fetch-link-page": PAGE,
    });

    expect(await capture()).toEqual({ status: "captured" });
    const params = fakes.calls.find((call) => call.op === "capture-screenshot")
      ?.params as Record<string, string>;
    expect(params.destinationKey).toContain(`/${CARD_ID}/screenshot/`);
    expect(
      gateway.callsTo("storage/ownership:registerObject")[0]?.args
    ).toEqual({ key: params.destinationKey, userId: USER_ID });
    expect(
      gateway.callsTo("linkMetadata:updateCardScreenshot")[0]?.args
    ).toMatchObject({
      screenshotBytes: CAPTURED_BYTES,
      screenshotHeight: 900,
      screenshotStorageKey: params.destinationKey,
      screenshotWidth: 1440,
    });
    expect(history()).toEqual(["in_progress", "completed"]);
  });

  const ARCHIVE_KEY = `users/u/cards/${CARD_ID}/page-archive/r1-archive.html`;
  const archivedCard = (kind: "full" | "text_only") =>
    Object.assign(linkCard(), {
      pageArchive: { kind, storageKey: ARCHIVE_KEY },
    });

  test("falls back to the page when the saved copy is declined, under the same key", async () => {
    const { capture, gateway, fakes } = setup(archivedCard("full"), {
      "capture-screenshot": (params) =>
        params.archiveKey
          ? { declined: "NOT_FOUND", message: "source_not_found" }
          : CAPTURED,
      "fetch-link-page": PAGE,
    });

    expect(await capture()).toEqual({ status: "captured" });
    expect(fakes.opsCalled()).toEqual([
      "capture-screenshot",
      "fetch-link-page",
      "capture-screenshot",
    ]);
    const [fromCopy, fromPage] = fakes.calls
      .filter((call) => call.op === "capture-screenshot")
      .map((call) => call.params as Record<string, string>);
    expect(fromPage?.htmlGzipBase64).toBeDefined();
    expect(fromPage?.destinationKey).toBe(fromCopy?.destinationKey);
    expect(gateway.callsTo("storage/ownership:registerObject")).toHaveLength(1);
  });
});
