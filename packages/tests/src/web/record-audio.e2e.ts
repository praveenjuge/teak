import type { Screen } from "e2e";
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

const startRecording = async (screen: Screen) => {
  await screen
    .getByRole("navigation", "Menu")
    .getByRole("button", "New")
    .click();
  await screen.getByRole("menuitem", "Record audio", { exact: false }).click();
  await expect(
    screen.getByRole("button", "Stop and Save", { exact: false })
  ).toBeEnabled();
};

test("a recording is thrown away with Escape, or saved as an audio card", {
  timeout: 90_000,
}, async ({ browser, screen, library }) => {
  await gotoApp(browser, "/");
  await browser.evaluate(hum);

  const newButton = screen
    .getByRole("navigation", "Menu")
    .getByRole("button", "New");
  await startRecording(screen);
  expect(await browser.evaluate(microphoneIsOn)).toBe(true);
  await browser.keyboard.press("Escape");
  await expect(screen.getByRole("dialog")).toHaveCount(0);
  await expect(newButton).toBeFocused();
  await expect.poll(() => browser.evaluate(microphoneIsOn)).toBe(false);

  await startRecording(screen);
  await expect(screen.getByText("0:01")).toBeVisible();
  await screen.getByRole("button", "Stop and Save", { exact: false }).click();
  await expect(screen.getByText("Audio recording saved")).toBeVisible({
    timeout: 30_000,
  });
  await expect(screen.getByRole("dialog")).toHaveCount(0);
  await expect(newButton).toBeFocused();
  await expect.poll(() => browser.evaluate(microphoneIsOn)).toBe(false);
  await expect
    .poll(
      async () => {
        const { items } = await library.client.cards.list({
          include: "metadata",
        });
        return items
          .filter((card) => card.fileName?.startsWith("recording_"))
          .map((card) => card.type);
      },
      { timeout: 30_000 }
    )
    .toEqual(["audio"]);
});
