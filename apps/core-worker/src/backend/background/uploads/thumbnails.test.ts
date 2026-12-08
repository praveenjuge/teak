import { beforeEach, describe, expect, test } from "bun:test";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import { THUMBNAIL_UNDO_WINDOW_MS } from "@teak/shared/thumbnails";
import { fakeCore } from "../../test/fakeCore";
import { session } from "../../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, runTasks, writeApp, writeV1 } from "../../test/writeCalls";
import * as vault from "../../vault/schema";

// A link card's own image (`card/thumbnailOverride.ts`) and Save PDF
// (`card/saveLinkedPdf.ts`, `card/linkedPdfs.ts`) in the backend, through the
// app API and `/v1`.

let world: Scenario;
const core = fakeCore(() => world);
const PREFIX = `${filesCardKeyPrefix("", TEAK_USER)}/`;
const PDF_URL = "https://arxiv.org/pdf/2401.01234";

let link: { _id: string };
let note: { _id: string };

beforeEach(async () => {
  world = await scenario();
  world.env = core.env();
  core.calls.length = 0;
  core.answers = {
    "finalize-image-upload": ({ destinationKey }) => ({
      decodedFormat: "image/png",
      destinationKey,
      height: 480,
      sourceEtag: "source",
      storedEtag: "stored",
      storedFileSize: 1000,
      storedMimeType: "image/png",
      width: 640,
    }),
    "delete-object": () => ({ deleted: true }),
    "store-linked-pdf": () => ({
      contentType: "application/pdf",
      reused: false,
      size: 4096,
      stored: true,
    }),
  };
  await world.put("users", [userDoc()]);
  link = doc("cards", {
    userId: TEAK_USER,
    type: "link",
    content: "A paper",
    url: "https://arxiv.org/abs/2401.01234",
    createdAt: 1,
    updatedAt: 1,
    metadata: { linkCategory: { category: "research", pdfUrl: PDF_URL } },
  });
  note = doc("cards", {
    userId: TEAK_USER,
    type: "text",
    content: "a note",
    createdAt: 2,
    updatedAt: 2,
  });
  await world.put("cards", [link, note] as never);
});

const card = (cardId: string) =>
  documents(world, vault.cards).find((row) => row._id === cardId);
const outbox = () => documents(world, vault.workflowDispatches);
const deletedKeys = () =>
  outbox()
    .filter((row) => row.kind === "deleteObjects")
    .flatMap((row) => row.keys as string[]);
const events = () =>
  outbox()
    .filter((row) => row.kind === "analyticsEvent")
    .map((row) => (row.params as { event: string }).event);

/** An image uploaded for the link, then set as its image. */
const replaceImage = async () => {
  const upload = await writeApp(
    world,
    "card/thumbnailOverride:createThumbnailUploadUrl",
    { cardId: link._id, fileSize: 1000, mimeType: "image/png" }
  );
  const set = await writeApp(world, "card/thumbnailOverride:setLinkThumbnail", {
    cardId: link._id,
    fileKey: upload.body.fileKey,
  });
  return { upload: upload.body, set: set.body };
};

describe("a link's own image", () => {
  test("upload URL, set, then replace: the replaced image waits for Undo", async () => {
    const first = await replaceImage();
    expect(first.upload).toEqual({
      expiresIn: 600,
      fileKey: expect.stringMatching(
        new RegExp(
          `^${PREFIX}upload-pending-v2/thumbnail-override-pending/[0-9a-f-]{36}-card-${link._id}$`,
          "u"
        )
      ),
      maxFileSize: 20 * 1024 * 1024,
      method: "PUT",
      uploadUrl: expect.any(String),
    });
    expect(first.set).toEqual({
      changeId: expect.any(String),
      undoUntil: expect.any(Number),
    });
    const override = card(link._id)?.thumbnailOverride;
    expect(override).toMatchObject({ width: 640, height: 480 });
    expect(override.storageKey).toStartWith(
      `${PREFIX}${link._id}/thumbnail-override/`
    );
    expect(deletedKeys()).toEqual([first.upload.fileKey]);

    const second = await replaceImage();
    expect(card(link._id)?.previousThumbnailOverride).toMatchObject({
      override: { storageKey: override.storageKey },
      changeId: second.set.changeId,
    });
    // Until Undo's window closes, the replaced image stays.
    await runTasks(world, Date.now());
    expect(deletedKeys()).not.toContain(override.storageKey);
    await runTasks(world, Date.now() + THUMBNAIL_UNDO_WINDOW_MS + 1000);
    expect(deletedKeys()).toContain(override.storageKey);
  });

  test("undo brings the image back, and the undone one goes", async () => {
    const first = await replaceImage();
    const firstKey = card(link._id)?.thumbnailOverride.storageKey;
    const second = await replaceImage();
    const secondKey = card(link._id)?.thumbnailOverride.storageKey;
    expect(first.set.changeId).not.toBe(second.set.changeId);
    const undone = await writeApp(
      world,
      "card/thumbnailOverride:undoThumbnailChange",
      { cardId: link._id, changeId: second.set.changeId }
    );
    expect(undone.body).toEqual({ status: "restored" });
    expect(card(link._id)?.thumbnailOverride.storageKey).toBe(firstKey);
    expect(card(link._id)).not.toHaveProperty("previousThumbnailOverride");
    await runTasks(world, Date.now() + THUMBNAIL_UNDO_WINDOW_MS + 1000);
    expect(deletedKeys()).toContain(secondKey);
    expect(deletedKeys()).not.toContain(firstKey);

    const again = await writeApp(
      world,
      "card/thumbnailOverride:undoThumbnailChange",
      { cardId: link._id, changeId: second.set.changeId }
    );
    expect(again.body).toEqual({ status: "expired", code: "UNDO_EXPIRED" });
  });

  test("reset goes back to the page's image; with none set it changes nothing", async () => {
    const none = await writeApp(
      world,
      "card/thumbnailOverride:resetLinkThumbnail",
      { cardId: link._id }
    );
    expect(none.body).toEqual({ changeId: null, undoUntil: null });
    await replaceImage();
    const reset = await writeApp(
      world,
      "card/thumbnailOverride:resetLinkThumbnail",
      { cardId: link._id }
    );
    expect(reset.body).toEqual({
      changeId: expect.any(String),
      undoUntil: expect.any(Number),
    });
    expect(card(link._id)).not.toHaveProperty("thumbnailOverride");
  });

  test("refuses another kind of card, an unsupported type, and a foreign upload", async () => {
    const text = await writeApp(
      world,
      "card/thumbnailOverride:createThumbnailUploadUrl",
      { cardId: note._id, fileSize: 10, mimeType: "image/png" }
    );
    expect(text.body).toMatchObject({
      code: "TYPE_MISMATCH",
      error: "Only link cards have an image to replace",
    });
    const tiff = await writeApp(
      world,
      "card/thumbnailOverride:createThumbnailUploadUrl",
      { cardId: link._id, fileSize: 10, mimeType: "image/tiff" }
    );
    expect(tiff.body.code).toBe("UNSUPPORTED_TYPE");
    const foreign = await writeApp(
      world,
      "card/thumbnailOverride:setLinkThumbnail",
      { cardId: link._id, fileKey: `${PREFIX}upload-pending-v2/file/x.png` }
    );
    expect(foreign.status).toBe(404);
    expect(foreign.body).toMatchObject({
      code: "NOT_FOUND",
      error: "Upload not found",
    });
  });

  test("/v1: upload, set and reset answer the card; a large image is 413", async () => {
    const tooLarge = await writeV1(world, "createThumbnailUpload", {
      params: { cardId: link._id },
      body: { fileSize: 21 * 1024 * 1024, mimeType: "image/png" },
    });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body).toEqual({
      code: "FILE_TOO_LARGE",
      error: "Images must be under 20 MB.",
    });
    const upload = await writeV1(world, "createThumbnailUpload", {
      params: { cardId: link._id },
      body: { fileSize: 1000, mimeType: "image/png" },
    });
    expect(upload.status).toBe(200);
    const set = await writeV1(world, "setCardThumbnail", {
      params: { cardId: link._id },
      body: { fileKey: upload.body.fileKey },
    });
    expect(set.status).toBe(200);
    expect(set.body.id).toBe(link._id);
    expect(set.body.thumbnailChange).toEqual({
      changeId: expect.any(String),
      undoUntil: expect.any(Number),
    });
    const reset = await writeV1(world, "resetCardThumbnail", {
      params: { cardId: link._id },
    });
    expect(reset.status).toBe(200);
    expect(reset.body.thumbnailChange?.changeId).toEqual(expect.any(String));
    expect(events()).toEqual([
      "card_thumbnail_replaced",
      "card_thumbnail_reset",
    ]);
    const unchanged = await writeV1(world, "resetCardThumbnail", {
      params: { cardId: link._id },
    });
    expect(unchanged.body.thumbnailChange).toBeNull();
    const missing = await writeV1(world, "resetCardThumbnail", {
      params: { cardId: "k0000000000000000000000000000zzz" },
    });
    expect(missing.status).toBe(404);
  });

  test("/v1 from a Teak app: undo takes the change it answers; the app sends its own events", async () => {
    const upload = await writeV1(world, "createThumbnailUpload", {
      params: { cardId: link._id },
      body: { fileSize: 1000, mimeType: "image/png" },
      session: session(),
    });
    const set = await writeV1(world, "setCardThumbnail", {
      params: { cardId: link._id },
      body: { fileKey: upload.body.fileKey },
      session: session(),
    });
    const undo = await writeV1(world, "undoCardThumbnail", {
      params: { cardId: link._id },
      body: { changeId: set.body.thumbnailChange.changeId },
      session: session(),
    });
    expect(undo.body).toEqual({ status: "restored" });
    expect(card(link._id)?.thumbnailOverride).toBeUndefined();
    expect(events()).toEqual([]);
  });
});

describe("Save PDF", () => {
  test("saves the paper as a document card once; again answers that card", async () => {
    const saved = await writeApp(world, "card/saveLinkedPdf:saveLinkedPdf", {
      cardId: link._id,
    });
    expect(saved.body).toEqual({ cardId: expect.any(String), created: true });
    const pdf = card(saved.body.cardId);
    expect(pdf).toMatchObject({
      type: "document",
      metadataTitle: "2401.01234.pdf",
      fileMetadata: { fileName: "2401.01234.pdf", fileSize: 4096 },
    });
    expect(core.calls.at(-1)).toEqual({
      op: "store-linked-pdf",
      params: { destinationKey: pdf?.fileKey, url: PDF_URL },
    });
    expect(documents(world, vault.linkedPdfs)[0]).toMatchObject({
      sourceCardId: link._id,
      cardId: saved.body.cardId,
      status: "done",
    });
    const again = await writeApp(world, "card/saveLinkedPdf:saveLinkedPdf", {
      cardId: link._id,
    });
    expect(again.body).toEqual({ cardId: saved.body.cardId, created: false });
  });

  test("/v1 from a Teak app makes the app's card, and the app sends its event", async () => {
    const saved = await writeV1(world, "saveCardPdf", {
      params: { cardId: link._id },
      session: session(),
    });
    expect(saved.status).toBe(201);
    expect(
      outbox()
        .filter((row) => row.kind === "analyticsEvent")
        .map((row) => row.params)
    ).toMatchObject([{ event: "card_created", properties: { source: "web" } }]);
  });

  test("a failed download frees the claim and answers its reason", async () => {
    core.answers["store-linked-pdf"] = { reason: "too_large", stored: false };
    const app = await writeApp(world, "card/saveLinkedPdf:saveLinkedPdf", {
      cardId: link._id,
    });
    expect(app.body).toMatchObject({
      code: "FILE_TOO_LARGE",
      error: "This PDF is too large. Teak keeps files up to 100 MB.",
    });
    expect(documents(world, vault.linkedPdfs)[0]?.status).toBe("failed");
    const v1 = await writeV1(world, "saveCardPdf", {
      params: { cardId: link._id },
    });
    expect(v1.status).toBe(413);
    expect(v1.body).toEqual({
      code: "FILE_TOO_LARGE",
      error: "This PDF is too large. Teak keeps files up to 100 MB.",
    });
    const noPdf = await writeApp(world, "card/saveLinkedPdf:saveLinkedPdf", {
      cardId: note._id,
    });
    expect(noPdf.body).toMatchObject({
      code: "INVALID_INPUT",
      error: "This card has no PDF to save.",
    });
  });
});
