import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

/** Drops one small file of each kind on the page. */
const dropFiles = (run: string) => {
  const ascii = (text: string) => new TextEncoder().encode(text);
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 900;
  canvas.getContext("2d")?.fillRect(100, 100, 600, 400);
  const png = Uint8Array.from(
    atob(canvas.toDataURL("image/png").split(",")[1] ?? ""),
    (char) => char.charCodeAt(0)
  );
  // 600 by 400, with one pixel drawn.
  const gif = new Uint8Array([
    ...ascii("GIF89a"),
    ...[0x58, 2, 0x90, 1, 0x80, 0, 0, 0, 0, 0, 255, 255, 255],
    ...[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b],
  ]);
  const mp4 = new Uint8Array([
    ...[0, 0, 0, 24],
    ...ascii("ftypmp42"),
    ...[0, 0, 0, 0],
    ...ascii("mp42isom"),
  ]);
  const wav = new Uint8Array(44 + 8000);
  const view = new DataView(wav.buffer);
  wav.set(ascii("RIFF"), 0);
  view.setUint32(4, 36 + 8000, true);
  wav.set(ascii("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  wav.set(ascii("data"), 36);
  view.setUint32(40, 8000, true);
  wav.fill(128, 44);
  const dataTransfer = new DataTransfer();
  for (const [name, bytes, type] of [
    ["png", png, "image/png"],
    ["gif", gif, "image/gif"],
    ["mp4", mp4, "video/mp4"],
    ["pdf", ascii("%PDF-1.4\n%%EOF\n"), "application/pdf"],
    ["wav", wav, "audio/wav"],
  ] as const) {
    dataTransfer.items.add(new File([bytes], `${run}.${name}`, { type }));
  }
  for (const type of ["dragenter", "dragover", "drop"]) {
    document.body.dispatchEvent(
      new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer })
    );
  }
  return null;
};

test("a picture, GIF, video, PDF or link's picture reaches the panel's edges, and audio lines up with its details", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const run = `media-${Date.now()}`;
      yield* Effect.promise(() => browser.evaluate(dropFiles, run));
      const ids = new Map<string, string>();
      const uploaded = () =>
        library.client.cards.list({ include: "metadata" }).then(({ items }) => {
          for (const { fileName, id } of items) {
            const kind = fileName?.startsWith(run) && fileName.split(".")[1];
            if (kind && !ids.has(kind)) {
              ids.set(kind, id);
              library.ids.push(id);
            }
          }
          return ids.size;
        });
      yield* Effect.promise(() =>
        expect.poll(uploaded, { timeout: 30_000 }).toBe(5)
      );
      const url = "https://example.com/no-picture";
      ids.set("link", yield* library.create(url, { cardType: "link", url }));
      const dialog = screen.getByRole("dialog");
      const open = Effect.fnUntraced(function* (kind: string) {
        yield* gotoApp(browser, `/?card=${ids.get(kind)}`);
        // Every detail shows, with nothing to press first.
        yield* Effect.promise(() =>
          expect(
            dialog.getByText(kind === "link" ? "URL" : "File type", {
              exact: true,
            })
          ).toBeVisible()
        );
      });

      for (const [kind, media] of [
        ["png", "img"],
        ["gif", "img"],
        ["mp4", "video"],
        ["pdf", "iframe"],
        // Where its picture goes.
        ["link", "[data-no-drop] > *"],
      ] as const) {
        yield* open(kind);
        const gaps = () =>
          browser.evaluate((selector: string) => {
            const stage = document.querySelector("[role=dialog] main");
            const shown = stage?.querySelector(selector);
            if (!(stage && shown)) {
              return null;
            }
            const around = stage.getBoundingClientRect();
            // An article's Preview and Read switch goes first.
            const start =
              stage.querySelector(".stage-toggle-bar")?.getBoundingClientRect()
                .bottom ?? around.top;
            const box = shown.getBoundingClientRect();
            return {
              corners: getComputedStyle(shown).borderRadius,
              left: Math.max(0, Math.round(box.left - around.left)),
              right: Math.max(0, Math.round(around.right - box.right)),
              top: Math.round(box.top - start),
            };
          }, media);
        yield* Effect.promise(() =>
          expect
            .poll(gaps, { message: kind })
            .toEqual({ corners: "0px", left: 0, right: 0, top: 0 })
        );
      }

      yield* open("wav");
      const edges = () =>
        browser.evaluate(() => {
          const boxOf = (selector: string) =>
            document.querySelector(selector)?.getBoundingClientRect();
          const player = boxOf("[role=dialog] .audio-player");
          const details = boxOf("[role=dialog] dl");
          return player && details
            ? [
                Math.round(player.left - details.left),
                Math.round(player.right - details.right),
              ]
            : null;
        });
      yield* Effect.promise(() => expect.poll(edges).toEqual([0, 0]));
      // Its name is the title under it, not a line of the player's too.
      yield* Effect.promise(() =>
        expect(
          browser.locator("[role=dialog] main").getByText(`${run}.wav`)
        ).toHaveCount(0)
      );

      // Each field's key comes right after its words, until it is typed in.
      const distances = () =>
        browser.evaluate(() =>
          [
            ...document.querySelectorAll("[role=dialog] [data-panel-field]"),
          ].map((field) => {
            const key = field.parentElement?.querySelector("kbd");
            return key && key.getClientRects().length > 0
              ? Math.round(
                  key.getBoundingClientRect().left -
                    field.getBoundingClientRect().right
                )
              : null;
          })
        );
      yield* Effect.promise(() => expect.poll(distances).toEqual([0, 0]));
      const notes = dialog.getByRole("textbox", "Notes");
      yield* Effect.promise(() => browser.keyboard.press("n"));
      yield* Effect.promise(() => expect(notes).toBeFocused());
      yield* Effect.promise(() => expect.poll(distances).toEqual([null, 0]));
    })
  ));
