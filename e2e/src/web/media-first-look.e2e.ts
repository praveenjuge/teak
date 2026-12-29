import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { hold } from "../helpers/answers";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

// Both run in the page as text, so they stay plain JavaScript.
const dropPicture = (name: string) => async () => {
  const canvas = new OffscreenCanvas(1800, 1200);
  canvas.getContext("2d")?.fillRect(100, 100, 600, 400);
  const files = new DataTransfer();
  files.items.add(
    new File([await canvas.convertToBlob()], name, { type: "image/png" })
  );
  document.body.dispatchEvent(
    new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: files,
    })
  );
  return null;
};

/** Records a second of a green canvas and drops it as a video. */
const dropVideo = (name: string) => async () => {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 180;
  const context = canvas.getContext("2d");
  const recorder = new MediaRecorder(canvas.captureStream(30), {
    mimeType: "video/webm",
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = ({ data }) => chunks.push(data);
  const stopped = new Promise((resolve) => {
    recorder.onstop = resolve;
  });
  recorder.start();
  for (let frame = 0; frame < 60; frame += 1) {
    if (context) {
      context.fillStyle = `rgb(0, ${150 + frame}, 0)`;
      context.fillRect(0, 0, 320, 180);
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  recorder.stop();
  await stopped;
  const files = new DataTransfer();
  files.items.add(new File(chunks, name, { type: "video/webm" }));
  document.body.dispatchEvent(
    new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: files,
    })
  );
  return null;
};

test("a picture opens with the grid's copy while the large one loads", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const large = yield* hold(browser, "GET", "/__images/v1/detail/**");
      const name = `look-${Date.now().toString(36)}.png`;
      yield* Effect.promise(() =>
        browser.evaluate(
          `(${dropPicture.toString()})(${JSON.stringify(name)})()`
        )
      );
      const tile = screen.getByRole("button", `Image: ${name}`);
      yield* Effect.promise(() =>
        expect(tile).toBeVisible({ timeout: 30_000 })
      );
      const cardId = () =>
        library.client.cards
          .list({ include: "metadata" })
          .then(
            ({ items }) =>
              items.find((item) => item.fileName === name && item.thumbnailUrl)
                ?.id
          );
      yield* Effect.promise(() =>
        expect.poll(cardId, { timeout: 30_000 }).toBeTruthy()
      );
      const id = yield* Effect.promise(cardId);
      if (id) {
        library.ids.push(id);
      }
      yield* Effect.promise(() => tile.click());
      const under = () =>
        browser.evaluate(
          () =>
            document.querySelector<HTMLImageElement>(
              '[role="dialog"] [data-slot="media-loading"] img'
            )?.naturalWidth ?? 0
        );
      yield* Effect.promise(() => expect.poll(under).toBeGreaterThan(0));
      expect(large.waiting.length).toBeGreaterThan(0);

      large.send();
      yield* Effect.promise(() =>
        expect(
          browser.locator('[role="dialog"] [data-slot="media-loading"]')
        ).toHaveCount(0)
      );
    })
  ));

test("a video shows its own still while it goes up", ({
  browser,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const upload = yield* hold(browser, "POST", "/v1/uploads");
      const name = `look-${Date.now().toString(36)}.webm`;
      yield* Effect.promise(() =>
        browser.evaluate(`(${dropVideo.toString()})(${JSON.stringify(name)})()`)
      );
      yield* Effect.promise(() =>
        expect.poll(() => upload.waiting.length).toBe(1)
      );
      const still = () =>
        browser.evaluate(async (label: string) => {
          const tile = document.querySelector(`[aria-label="${label}"]`);
          const picture = tile?.querySelector<HTMLImageElement>("img");
          if (!picture?.naturalWidth) {
            return null;
          }
          const canvas = new OffscreenCanvas(1, 1);
          const context = canvas.getContext("2d");
          context?.drawImage(picture, 0, 0, 1, 1);
          const [red = 255, green = 0] =
            context?.getImageData(0, 0, 1, 1).data ?? [];
          return green > 100 && red < 60 ? "green" : "other";
        }, `Video: ${name}`);
      yield* Effect.promise(() => expect.poll(still).toBe("green"));
      upload.send();
    })
  ));
