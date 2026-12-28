import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const calls: string[] = [];
mock.module("@/lib/posthogSlim", () => ({
  TEAK_POSTHOG_EXTENSIONS: {},
  default: {
    init: (_token: string, options: Record<string, unknown>) => {
      calls.push(
        `init replay=${!options.disable_session_recording} surveys=${!options.disable_surveys}`
      );
    },
    register: () => undefined,
    set_config: ({ disable_surveys }: { disable_surveys?: boolean }) => {
      calls.push(`surveys=${!disable_surveys}`);
    },
    startSessionRecording: () => calls.push("replay"),
    surveys: { loadIfEnabled: () => calls.push("load surveys") },
  },
}));
afterAll(() => mock.restore());

const { startPostHog } = await import("@/lib/posthog-client");

const passTime = Effect.gen(function* () {
  for (let step = 0; step < 20; step += 1) {
    yield* TestClock.adjust("1 second");
    // Lets the import and the page's idle callback come in between.
    yield* Effect.promise(() => new Promise((done) => setTimeout(done, 1)));
  }
});

test("replay and surveys load only once someone uses the page", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const running = yield* Effect.forkChild(startPostHog("phc_test"));
      yield* passTime;
      expect(calls).toEqual(["init replay=false surveys=false"]);

      // A missing site icon isn't someone using the page.
      const icon = document.body.appendChild(document.createElement("img"));
      icon.dispatchEvent(new Event("error"));
      yield* passTime;
      expect(calls).toHaveLength(1);

      window.dispatchEvent(new Event("pointerdown"));
      yield* passTime;
      expect(calls.slice(1)).toEqual([
        "replay",
        "surveys=true",
        "load surveys",
      ]);
      yield* Fiber.interrupt(running);
    }).pipe(Effect.provide(TestClock.layer()))
  ));
