import { expect, test } from "bun:test";
import { pendingUploads } from "../pendingUploads";

const file = (name: string, type = "image/png") =>
  new File(["x"], name, { type });

test("a dropped file shows a card at once, with its progress", () => {
  const photo = file("photo.png");
  const id = pendingUploads.add(photo, 5);
  const entry = pendingUploads.entry(id);
  expect(entry?.card).toMatchObject({
    fileName: "photo.png",
    id,
    savedAt: 5,
    type: "image",
  });
  expect(pendingUploads.snapshot()[0]?.card.id).toBe(id);

  pendingUploads.progress(photo, 40);
  expect(pendingUploads.entry(id)?.progress).toBe(40);
  pendingUploads.remove(id);
  expect(pendingUploads.entry(id)).toBeUndefined();
});

test("a failed upload stays with its reason, and Retry sends the same file again", () => {
  const notes = file("notes.pdf", "application/pdf");
  const id = pendingUploads.add(notes);
  expect(pendingUploads.entry(id)?.card.type).toBe("document");
  pendingUploads.failed(notes, "Too large");
  expect(pendingUploads.entry(id)?.failed).toBe("Too large");

  const retried: File[] = [];
  const stop = pendingUploads.onRetry((again) => {
    retried.push(again);
    // The queue takes it again: the same card, reset.
    pendingUploads.add(again);
  });
  pendingUploads.retry(id);
  stop();
  expect(retried).toEqual([notes]);
  expect(pendingUploads.entry(id)).toMatchObject({ progress: 0 });
  expect(pendingUploads.entry(id)?.failed).toBeUndefined();
  pendingUploads.remove(id);
});

test("a made card's placeholder knows the card that replaces it", () => {
  const clip = file("clip.mp4", "video/mp4");
  const id = pendingUploads.add(clip);
  pendingUploads.saved(clip, "card_clip");
  expect(pendingUploads.entry(id)).toMatchObject({
    cardId: "card_clip",
    progress: 100,
  });
  pendingUploads.remove(id);
});
