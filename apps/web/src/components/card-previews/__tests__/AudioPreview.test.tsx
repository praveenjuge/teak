import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ClientCard } from "@/lib/cardTypes";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterAll(() => GlobalRegistrator.unregister());
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AudioPreview } = await import("../AudioPreview");

test("recording uses the uploaded duration until metadata arrives, resumes once and disables controls if the new URL fails", async () => {
  const transport = await createAppTransport();
  const refresh = mock(() =>
    Promise.resolve({ url: "https://files.teakvault.com/cards/new.webm" })
  );
  transport.onCall(() => refresh());
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const card = {
    id: "recording",
    type: "audio",
    fileDuration: 61,
    fileUrl: "https://files.teakvault.com/cards/original.webm",
    aiTranscript: "<spoken>",
  } as ClientCard;
  try {
    await act(() =>
      root.render(
        <transport.Provider>
          <AudioPreview card={card} />
        </transport.Provider>
      )
    );
    const audio = container.querySelector("audio") as HTMLAudioElement;
    const seek = container.querySelector("input") as HTMLInputElement;
    const button = container.querySelector("button") as HTMLButtonElement;
    const play = mock(() => Promise.resolve());
    audio.play = play;
    const dispatch = async (type: string) =>
      await act(() => {
        audio.dispatchEvent(new Event(type));
      });
    expect(container.textContent).toContain("<spoken>");
    Object.defineProperty(audio, "duration", {
      value: Number.POSITIVE_INFINITY,
      configurable: true,
    });
    await dispatch("loadedmetadata");
    expect(seek.max).toBe("61");
    await act(() => button.click());
    expect(play).toHaveBeenCalledTimes(1);
    await dispatch("play");
    expect(button.getAttribute("aria-label")).toBe("Pause");
    Object.defineProperty(audio, "duration", { value: 70, configurable: true });
    await dispatch("durationchange");
    await act(() => {
      seek.value = "42";
      seek.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(audio.currentTime).toBe(42);
    expect(seek.getAttribute("aria-valuetext")).toBe("0:42 of 1:10");
    await dispatch("error");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(audio.src).toContain("new.webm");
    audio.currentTime = 0;
    await dispatch("loadedmetadata");
    expect(audio.currentTime).toBe(42);
    expect(play).toHaveBeenCalledTimes(2);
    await dispatch("ended");
    expect(seek.value).toBe("0");
    await dispatch("error");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    expect(seek.disabled).toBe(true);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "couldn't be loaded"
    );
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
});
