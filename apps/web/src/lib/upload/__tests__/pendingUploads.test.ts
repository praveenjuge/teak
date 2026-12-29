import { expect } from "bun:test";
import { it, TestClock } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ClientCard } from "../../cardTypes";
import {
  forgetUpload,
  pendingUploadOf,
  pendingUploadsAtom,
  uploadFails,
  uploadLands,
  uploadMoves,
  uploadShowsMore,
  uploadStarts,
  withLocalPreview,
} from "../pendingUploads";

const file = (name: string, type = "image/png") =>
  new File(["x"], name, { type });

/** A file's card as the library shows it, once it starts to go up. */
const started = Effect.fnUntraced(function* (added: File) {
  yield* uploadStarts(added);
  const [entry] = yield* Atom.get(pendingUploadsAtom);
  return entry?.card.id ?? "";
});
const shown = (id: string) => Atom.get(pendingUploadOf(id));

it.effect("a dropped file shows a card at once, with its progress", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(5);
    const photo = file("photo.png");
    const id = yield* started(photo);
    expect((yield* shown(id))?.card).toMatchObject({
      fileName: "photo.png",
      id,
      savedAt: 5,
      type: "image",
    });

    yield* uploadMoves(photo, 40);
    expect((yield* shown(id))?.progress).toBe(40);
    yield* forgetUpload(id);
    expect(yield* shown(id)).toBeNull();
  }).pipe(Effect.provide(AtomRegistry.layer))
);

it.effect(
  "a failed upload keeps its card and reason until it's sent again",
  () =>
    Effect.gen(function* () {
      const notes = file("notes.pdf", "application/pdf");
      const id = yield* started(notes);
      expect((yield* shown(id))?.card.type).toBe("document");
      yield* uploadFails(notes, "Too large");
      expect(yield* shown(id)).toMatchObject({
        failed: "Too large",
        file: notes,
      });

      yield* uploadStarts(notes);
      expect(yield* Atom.get(pendingUploadsAtom)).toHaveLength(1);
      expect(yield* shown(id)).toMatchObject({ progress: 0 });
      expect((yield* shown(id))?.failed).toBeUndefined();
    }).pipe(Effect.provide(AtomRegistry.layer))
);

it.effect(
  "a made card's placeholder knows the card that replaces it, then goes",
  () =>
    Effect.gen(function* () {
      const clip = file("clip.mp4", "video/mp4");
      const id = yield* started(clip);
      yield* uploadLands(clip, "card_clip");
      expect(yield* shown(id)).toMatchObject({
        cardId: "card_clip",
        progress: 100,
      });
      // A video's own still takes about ten seconds.
      yield* TestClock.adjust("29 seconds");
      expect(yield* shown(id)).not.toBeNull();
      yield* TestClock.adjust("1 second");
      expect(yield* shown(id)).toBeNull();
    }).pipe(Effect.provide(AtomRegistry.layer))
);

it.effect("a picture's placeholder stays until its card has a picture", () =>
  Effect.gen(function* () {
    const photo = file("photo.png");
    const id = yield* started(photo);
    yield* uploadLands(photo, "card_photo");
    const upload = yield* shown(id);
    if (!upload) {
      throw new Error("no placeholder");
    }
    const made = {
      ...upload.card,
      fileUrl: null,
      id: "card_photo",
      processingStatus: { renderables: { status: "pending" } },
      thumbnailUrl: null,
    } as unknown as ClientCard;
    expect(uploadShowsMore(upload, made)).toBe(true);
    expect(uploadShowsMore(upload, { ...made, thumbnailUrl: "/p.webp" })).toBe(
      false
    );
    // Its tile keeps the local one under it while that loads.
    expect(withLocalPreview(made, upload)).toMatchObject({
      id: "card_photo",
      localPreviewUrl: upload.card.fileUrl,
    });
    // A file that couldn't be read never gets one.
    const failed = { renderables: { status: "failed" } };
    expect(uploadShowsMore(upload, { ...made, processingStatus: failed })).toBe(
      false
    );
  }).pipe(Effect.provide(AtomRegistry.layer))
);
