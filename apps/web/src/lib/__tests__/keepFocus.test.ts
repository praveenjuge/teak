import { afterEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { keepFocus } from "@/lib/keepFocus";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

afterEach(() => {
  document.body.replaceChildren();
});

const draw = (html: string) => {
  document.body.innerHTML = html;
  return document.querySelector<HTMLElement>("#held") as HTMLElement;
};

/** Lets the page tell its observers. */
const told = Effect.promise(() => Bun.sleep(5));

it.effect("a button that goes with the focus gives it to the grid", () =>
  Effect.gen(function* () {
    yield* keepFocus;
    const held = draw(
      '<main id="main-content"><div data-card-id="a" tabindex="0"></div></main><button id="held"></button>'
    );
    held.focus();
    held.remove();
    yield* told;
    yield* TestClock.adjust("500 millis");
    expect(document.activeElement?.getAttribute("data-card-id")).toBe("a");
  })
);

it.effect("with a window open, the window takes it, not the page behind", () =>
  Effect.gen(function* () {
    yield* keepFocus;
    const held = draw(
      '<main id="main-content"><div data-card-id="a" tabindex="0"></div></main><div role="dialog" aria-modal="true" tabindex="-1" id="open"></div><div role="dialog" aria-modal="true" tabindex="-1" id="closing" inert></div><button id="held"></button>'
    );
    held.focus();
    held.remove();
    yield* told;
    yield* TestClock.adjust("500 millis");
    expect(document.activeElement?.id).toBe("open");
  })
);

it.effect("with no grid, the page itself takes it", () =>
  Effect.gen(function* () {
    yield* keepFocus;
    const held = draw('<main id="main-content"></main><button id="held">');
    held.focus();
    held.remove();
    yield* told;
    yield* TestClock.adjust("500 millis");
    expect(document.activeElement?.id).toBe("main-content");
  })
);

it.effect("a place chosen meanwhile stays", () =>
  Effect.gen(function* () {
    yield* keepFocus;
    const held = draw(
      '<main id="main-content"></main><input id="next"><button id="held">'
    );
    held.focus();
    held.remove();
    yield* told;
    document.querySelector<HTMLElement>("#next")?.focus();
    yield* TestClock.adjust("500 millis");
    expect(document.activeElement?.id).toBe("next");
  })
);
