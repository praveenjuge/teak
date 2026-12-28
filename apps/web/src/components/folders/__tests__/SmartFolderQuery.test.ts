import { expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, renderHtml, draw } =
  await import("@/__tests__/helpers/page");
const { SmartQueryChips } = await import("../SmartQueryChips");
const { smartQueryProps } = await import("../smartQueryProps");
const { makeTranslations } = await import("@/lib/i18n");
const { englishMessages } = await import("@teak/shared/i18n");
const { t } = makeTranslations({ locale: "en", messages: englishMessages });

it.live(
  "a saved search keeps exclusions and updates missing folders after hydration",
  () =>
    Effect.gen(function* () {
      const query = 'folder:Design -tag:draft "open source"';
      const view = (names: string[]) =>
        draw(
          SmartQueryChips,
          smartQueryProps(
            { folderNames: new Set(names), inline: true, query },
            t
          )
        );
      const host = document.body.appendChild(document.createElement("div"));
      let root: Page | undefined;
      yield* Effect.gen(function* () {
        host.innerHTML = renderHtml(view([]));
        const labels = () =>
          Array.from(host.querySelectorAll("li"), (item) => item.textContent);
        expect(host.querySelector("ul")?.getAttribute("aria-label")).toBe(
          `Search: ${query}`
        );
        expect(labels()).toContain("No folder named Design");
        expect(labels()).toContain("open source");
        expect(labels().some((text) => text?.includes("−notdraft"))).toBe(true);
        yield* act(() => {
          root = openPage(host, undefined, view([]));
        });
        yield* act(() => root?.show(view(["design"])));
        expect(labels()).not.toContain("No folder named Design");
        expect(labels().some((text) => text?.includes("Design"))).toBe(true);
        expect(labels().some((text) => text?.includes("−notdraft"))).toBe(true);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* act(() => root?.close());
            host.remove();
          })
        )
      );
    })
);
