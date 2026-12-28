import { expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import { PaletteView } from "../PaletteView";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

it.live(
  "Enter targets the first remote result when a query resolves to matching cards",
  () =>
    Effect.gen(function* () {
      const root = document.body.appendChild(document.createElement("div"));
      const events: unknown[] = [];
      const props = {
        open: true,
        query: "music",
        title: "Commands",
        description: "Pick one",
        inputLabel: "Search commands",
        placeholder: "Search",
        resultsLabel: "Results",
        thenLabel: "then",
        smart: "smart",
        noResults: "No matches",
        loading: "Looking",
        error: "Failed",
        status: "loading" as const,
        groups: [{ id: "cards", heading: "Cards", options: [] }],
      };
      yield* Effect.addFinalizer(() => Effect.sync(() => root.remove()));
      const view = yield* BrowserHost.mountEffect(
        PaletteView,
        { ...props, open: false },
        root,
        {
          onEmit: (event) => events.push(event),
        }
      );
      view.setProps(props);
      for (
        let i = 0;
        i < 60 &&
        !document.activeElement?.matches('[data-slot="command-input"]');
        i++
      ) {
        yield* Effect.sleep(5);
      }
      const input = document.querySelector('[data-slot="command-input"]');
      expect(input).toBeTruthy();
      expect(document.activeElement === input).toBe(true);
      view.setProps({
        ...props,
        status: "ready",
        groups: [
          {
            id: "cards",
            heading: "Cards",
            options: ["a", "b"].map((value) => ({
              value,
              label: "music",
              icon: "text" as const,
            })),
          },
        ],
      });
      yield* Effect.yieldNow;
      expect(document.querySelectorAll("[role=option]")).toHaveLength(2);
      input?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        })
      );
      expect(events).toEqual([{ _tag: "Pick", value: "a" }]);
    })
);
