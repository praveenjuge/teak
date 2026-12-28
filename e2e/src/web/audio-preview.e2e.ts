import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("uploaded audio plays, pauses and seeks in the card", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const name = `recording-${Date.now()}.wav`;
      yield* Effect.promise(() =>
        browser.evaluate((fileName: string) => {
          // Eight seconds of silent mono PCM. Exercise the browser's real audio decoder.
          const length = 8000 * 8;
          const bytes = new Uint8Array(44 + length);
          const view = new DataView(bytes.buffer);
          const write = (offset: number, text: string) =>
            bytes.set(new TextEncoder().encode(text), offset);
          write(0, "RIFF");
          view.setUint32(4, 36 + length, true);
          write(8, "WAVEfmt ");
          view.setUint32(16, 16, true);
          view.setUint16(20, 1, true);
          view.setUint16(22, 1, true);
          view.setUint32(24, 8000, true);
          view.setUint32(28, 8000, true);
          view.setUint16(32, 1, true);
          view.setUint16(34, 8, true);
          write(36, "data");
          view.setUint32(40, length, true);
          bytes.fill(128, 44);
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(
            new File([bytes], fileName, { type: "audio/wav" })
          );
          for (const type of ["dragenter", "dragover", "drop"]) {
            document.body.dispatchEvent(
              new DragEvent(type, {
                bubbles: true,
                cancelable: true,
                dataTransfer,
              })
            );
          }
          return null;
        }, name)
      );
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              runSpec(
                Effect.gen(function* () {
                  const cards = yield* Effect.promise(() =>
                    library.client.cards.list({ include: "metadata" })
                  );
                  const card = cards.items.find(
                    (item) => item.fileName === name
                  );
                  if (card && !library.ids.includes(card.id)) {
                    library.ids.push(card.id);
                  }
                  return card?.type;
                })
              ),
            { timeout: 30_000 }
          )
          .toBe("audio")
      );
      // The stack makes no waveform, so the card gets one here.
      yield* Effect.promise(() =>
        browser.route(/\/v1\/cards[/?]/u, (route) =>
          runSpec(
            Effect.gen(function* () {
              // Writes, such as "opened", answer with no body to change.
              if (route.request.method !== "GET") {
                yield* Effect.promise(() => route.continue());
                return;
              }
              const response = yield* Effect.promise(() => route.fetch());
              const body = (yield* Effect.promise(() =>
                response.json()
              )) as Record<string, unknown>;
              const peaks = (count: number) =>
                Array.from({ length: count }, (_, index) => (index * 37) % 100);
              const audioWaveform = { detail: peaks(200), grid: peaks(28) };
              const listed = body.items as { id: string }[] | undefined;
              yield* Effect.promise(() =>
                route.fulfill({
                  json: listed
                    ? {
                        ...body,
                        items: listed.map((item) =>
                          item.id === library.ids[0]
                            ? { ...item, audioWaveform }
                            : item
                        ),
                      }
                    : { ...body, audioWaveform },
                  status: response.status,
                })
              );
            })
          )
        )
      );
      yield* gotoApp(browser, `/?card=${library.ids[0]}`);
      const dialog = screen.getByRole("dialog");
      const barWidths = () =>
        Effect.promise(() =>
          browser.evaluate(() =>
            [...document.querySelectorAll("[role=dialog] [data-wave-bar]")]
              .map((bar) => bar.getBoundingClientRect().width)
              .filter((width) => width > 0)
          )
        );
      // The bars stay wide enough to see however narrow the player is.
      for (const width of [390, 820, 1280]) {
        yield* Effect.promise(() =>
          browser.setViewport({ height: 800, width })
        );
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              runSpec(
                Effect.gen(function* () {
                  const widths = yield* barWidths();
                  // A card with no waveform yet has 45 bars.
                  return widths.length >= 50 ? Math.min(...widths) : 0;
                })
              )
            )
            .toBeGreaterThanOrEqual(1)
        );
      }
      yield* Effect.promise(() => dialog.getByRole("button", "Play").click());
      const time = () =>
        browser.evaluate(
          () => document.querySelector("audio")?.currentTime ?? 0
        );
      yield* Effect.promise(() => expect.poll(time).toBeGreaterThan(0));
      yield* Effect.promise(() => dialog.getByRole("button", "Pause").click());
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Play")).toBeVisible()
      );
      yield* Effect.promise(() =>
        dialog.getByRole("slider", "Seek").press("End")
      );
      yield* Effect.promise(() => expect.poll(time).toBeGreaterThan(7));
    })
  ));
