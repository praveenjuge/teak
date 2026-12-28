import { afterAll, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { ClientCard } from "@/lib/cardTypes";

GlobalRegistrator.register({ url: "http://localhost:3000" });
afterAll(() => GlobalRegistrator.unregister());
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { act, openPage } = await import("@/__tests__/helpers/page");
const { Preview } = await import("./views");

it.live(
  "recording uses the uploaded duration until metadata arrives, resumes once and disables controls if the new URL fails",
  () =>
    Effect.gen(function* () {
      const transport = yield* Effect.promise(() => createAppTransport());
      const refresh = mock(() =>
        Promise.resolve({ url: "https://files.teakvault.com/cards/new.webm" })
      );
      transport.onCall(() => refresh());
      const container = document.body.appendChild(
        document.createElement("div")
      );
      const root = openPage(container, transport.client);
      const card = {
        id: "recording",
        type: "audio",
        fileDuration: 61,
        fileUrl: "https://files.teakvault.com/cards/original.webm",
        aiTranscript: "<spoken>",
      } as ClientCard;
      yield* Effect.gen(function* () {
        yield* act(() => root.show(Preview({ card })));
        const audio = container.querySelector("audio") as HTMLAudioElement;
        const seek = container.querySelector("input") as HTMLInputElement;
        const button = container.querySelector("button") as HTMLButtonElement;
        const play = mock(() => Promise.resolve());
        audio.play = play;
        const dispatch = (type: string) =>
          act(() => {
            audio.dispatchEvent(new Event(type));
          });
        expect(container.textContent).toContain("<spoken>");
        Object.defineProperty(audio, "duration", {
          value: Number.POSITIVE_INFINITY,
          configurable: true,
        });
        yield* dispatch("loadedmetadata");
        expect(seek.max).toBe("61");
        yield* act(() => button.click());
        expect(play).toHaveBeenCalledTimes(1);
        yield* dispatch("play");
        expect(button.getAttribute("aria-label")).toBe("Pause");
        Object.defineProperty(audio, "duration", {
          value: 70,
          configurable: true,
        });
        yield* dispatch("durationchange");
        yield* act(() => {
          seek.value = "42";
          seek.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(audio.currentTime).toBe(42);
        expect(seek.getAttribute("aria-valuetext")).toBe("0:42 of 1:10");
        yield* dispatch("error");
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(audio.src).toContain("new.webm");
        audio.currentTime = 0;
        yield* dispatch("loadedmetadata");
        expect(audio.currentTime).toBe(42);
        expect(play).toHaveBeenCalledTimes(2);
        yield* dispatch("ended");
        expect(seek.value).toBe("0");
        yield* dispatch("error");
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(button.disabled).toBe(true);
        expect(seek.disabled).toBe(true);
        expect(
          container.querySelector('[role="status"]')?.textContent
        ).toContain("couldn't be loaded");
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* act(() => root.close());
            container.remove();
          })
        )
      );
    })
);
