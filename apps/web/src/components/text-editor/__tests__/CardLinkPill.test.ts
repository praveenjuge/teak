import { afterAll, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { CardLinkTarget } from "../types";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { Editor } = await import("@tiptap/core");
const { documentExtensions } = await import("../markdownDocument");
const { englishTranslator } = await import("@/lib/englishTranslators");
const { cardLinkPills } = await import("../CardLinkPill");
afterAll(() => GlobalRegistrator.unregister());

it.live(
  "link pills refresh, select and open without changing saved title, then disconnect when removed",
  () =>
    Effect.gen(function* () {
      const target: CardLinkTarget = {
        id: "example",
        title: "Updated",
        type: "image",
        missing: false,
      };
      const open = mock((_id: string) => undefined);
      const links = (link?: CardLinkTarget) => ({
        onOpenCard: open,
        t: englishTranslator("textEditor"),
        targets: link ? new Map([[link.id, link]]) : undefined,
      });
      const pills = cardLinkPills(links());
      const element = document.body.appendChild(document.createElement("div"));
      const editor = new Editor({
        element,
        extensions: documentExtensions({ cardLinkNode: pills.node }),
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "cardLink",
                  attrs: { cardId: target.id, title: "Original" },
                },
              ],
            },
          ],
        },
      });
      const pill = element.querySelector("[data-card-link-pill]");
      if (!pill) {
        throw new Error("Missing card link pill");
      }
      expect(pill.textContent).toBe("Original");
      const doc = editor.state.doc;
      pills.show(links({ ...target, missing: true }));
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(pill.hasAttribute("data-missing")).toBe(true);
      expect(pill.querySelector("a")).toBeNull();
      pills.show(links(target));
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(pill.textContent).toBe("Updated");
      expect(editor.state.doc).toBe(doc);
      const link = pill.querySelector("a");
      if (!link) {
        throw new Error("Expected navigable card link");
      }
      editor.commands.setNodeSelection(1);
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(link.classList.contains("ring-2")).toBe(true);
      link.click();
      expect(open).toHaveBeenCalledWith(target.id);
      editor.commands.clearContent();
      yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      expect(element.querySelector("[data-card-link-pill]")).toBeNull();
      link.click();
      expect(open).toHaveBeenCalledTimes(1);
      editor.destroy();
      element.remove();
    })
);
