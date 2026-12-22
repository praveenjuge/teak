import type { Screen } from "e2e";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

/** A microphone that hums: the browser under test has none. */
const hum = () => {
  navigator.mediaDevices.getUserMedia = () => {
    const audio = new AudioContext();
    const tone = audio.createOscillator();
    const out = audio.createMediaStreamDestination();
    tone.connect(out);
    tone.start();
    (window as { microphone?: MediaStream }).microphone = out.stream;
    return Promise.resolve(out.stream);
  };
  return null;
};
const microphoneIsOn = () =>
  (window as { microphone?: MediaStream }).microphone
    ?.getTracks()
    .some((track) => track.readyState === "live") ?? false;

const startRecording = Effect.fnUntraced(function* (screen: Screen) {
  yield* Effect.promise(() =>
    screen.getByRole("navigation", "Menu").getByRole("button", "New").click()
  );
  yield* Effect.promise(() =>
    screen.getByRole("menuitem", "Record audio", { exact: false }).click()
  );
  yield* Effect.promise(() =>
    expect(
      screen.getByRole("button", "Stop and Save", { exact: false })
    ).toBeEnabled()
  );
});

test(
  "a recording is thrown away with Escape, or saved as an audio card",
  {
    timeout: 90_000,
  },
  ({ browser, screen, library }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");
        yield* Effect.promise(() => browser.evaluate(hum));

        const newButton = screen
          .getByRole("navigation", "Menu")
          .getByRole("button", "New");
        yield* startRecording(screen);
        expect(
          yield* Effect.promise(() => browser.evaluate(microphoneIsOn))
        ).toBe(true);
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).toHaveCount(0)
        );
        yield* Effect.promise(() => expect(newButton).toBeFocused());
        yield* Effect.promise(() =>
          expect.poll(() => browser.evaluate(microphoneIsOn)).toBe(false)
        );

        yield* startRecording(screen);
        yield* Effect.promise(() =>
          expect(screen.getByText("0:01")).toBeVisible()
        );
        yield* Effect.promise(() =>
          screen.getByRole("button", "Stop and Save", { exact: false }).click()
        );
        yield* Effect.promise(() =>
          expect(screen.getByText("Audio recording saved")).toBeVisible({
            timeout: 30_000,
          })
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).toHaveCount(0)
        );
        yield* Effect.promise(() => expect(newButton).toBeFocused());
        yield* Effect.promise(() =>
          expect.poll(() => browser.evaluate(microphoneIsOn)).toBe(false)
        );
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.gen(function* () {
                    const { items } = yield* Effect.promise(() =>
                      library.client.cards.list({
                        include: "metadata",
                      })
                    );
                    return items
                      .filter((card) => card.fileName?.startsWith("recording_"))
                      .map((card) => card.type);
                  })
                ),
              { timeout: 30_000 }
            )
            .toEqual(["audio"])
        );
      })
    )
);
