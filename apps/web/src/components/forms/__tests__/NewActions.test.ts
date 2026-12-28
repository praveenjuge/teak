import { expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { NewActions } = await import("../NewActions");

it.live(
  "New dispatches upload and recording in the input event, then opens the composer after dismissal",
  () =>
    Effect.gen(function* () {
      const host = document.body.appendChild(document.createElement("div"));
      const root = openPage(host);
      const controls = {
        newNote: mock(() => undefined),
        recordAudio: mock(() => undefined),
        uploadFiles: mock(() => undefined),
      };
      const settle = () => act(() => window.happyDOM.waitUntilComplete());
      const press = (key: string) => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
        );
      };
      const reopen = Effect.fnUntraced(function* () {
        yield* settle();
        expect(
          host.querySelector("button")?.getAttribute("aria-expanded")
        ).toBe("false");
        yield* act(() => host.querySelector("button")?.click());
        yield* settle();
      });
      yield* Effect.gen(function* () {
        yield* act(() =>
          root.show(
            draw(
              NewActions,
              {
                add: {
                  canStartRecording: true,
                  isUploading: false,
                  newNote: true,
                },
                className: "",
                phone: true,
              },
              (event) => {
                if (event._tag === "Picked") {
                  controls[event.value]();
                }
              }
            )
          )
        );
        yield* settle();
        yield* act(() => {
          press("u");
          expect(controls.uploadFiles).toHaveBeenCalledTimes(1);
        });
        yield* reopen();
        yield* act(() => {
          host.querySelector<HTMLElement>('[aria-keyshortcuts="R"]')?.click();
          expect(controls.recordAudio).toHaveBeenCalledTimes(1);
        });
        yield* reopen();
        yield* act(() => press("n"));
        yield* settle();
        expect(controls.newNote).toHaveBeenCalledTimes(1);
        expect(
          host.querySelector("button")?.getAttribute("aria-expanded")
        ).toBe("false");
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* act(() => root.close());
            host.remove();
          })
        )
      );
    })
);
