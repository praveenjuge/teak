import { afterAll, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { CardLinkTarget } from "../types";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { attach, closeAfterEach, settle } = await import("./attachEditor");
const { selectAll } = await import("../note/edits");
closeAfterEach();
afterAll(() => GlobalRegistrator.unregister());

const ID = "k17a8m9x2p3q4r5s6t7u8v9w0y1z2a3b";
const settled = Effect.promise(() => settle());

it.live(
  "link pills refresh, select and open without changing saved title, then disconnect when removed",
  () =>
    Effect.gen(function* () {
      const target: CardLinkTarget = {
        id: ID,
        missing: false,
        title: "Updated",
        type: "image",
      };
      const { editor, element, options, reports, show } = attach({
        opensCards: true,
        value: `[[Original|teak:${ID}]]`,
      });
      const refresh = (link: CardLinkTarget) =>
        show({
          ...options,
          cardLinks: {
            search: () => Effect.succeed([]),
            targets: new Map([[link.id, link]]),
          },
        });
      const pill = element.querySelector("[data-card-link-pill]");
      if (!pill) {
        throw new Error("Missing card link pill");
      }
      yield* settled;
      expect(pill.textContent).toBe("Original");
      const { blocks } = editor.state();
      refresh({ ...target, missing: true });
      yield* settled;
      expect(pill.hasAttribute("data-missing")).toBe(true);
      expect(pill.querySelector("a")).toBeNull();
      refresh(target);
      yield* settled;
      expect(pill.textContent).toBe("Updated");
      expect(editor.state().blocks).toBe(blocks);
      const link = pill.querySelector("a");
      if (!link) {
        throw new Error("Expected navigable card link");
      }
      editor.run(selectAll);
      yield* settled;
      expect(pill.hasAttribute("data-selected")).toBe(true);
      link.click();
      expect(reports.openCard).toHaveBeenCalledWith(ID);
      editor.type("x");
      yield* settled;
      expect(element.querySelector("[data-card-link-pill]")).toBeNull();
      link.click();
      expect(reports.openCard).toHaveBeenCalledTimes(1);
    })
);
