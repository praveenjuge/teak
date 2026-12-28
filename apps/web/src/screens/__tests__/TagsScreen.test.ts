import { afterEach, beforeEach, expect, mock, setSystemTime } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import { refused } from "@/__tests__/helpers/v1Refusal";
import type { TagOperationView } from "@/lib/tags";

GlobalRegistrator.register({ url: "http://localhost:3000" });

interface Summary {
  isComplete: boolean;
  items: { count: number; label?: string; name: string }[];
}
let summary: Summary | null | undefined;
const write = mock((): Effect.Effect<unknown, Error> => Effect.succeed(null));

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();

const toast = {
  error: mock(
    (_title: string, _options?: { action?: { onClick: () => void } }) =>
      undefined
  ),
  loading: mock(),
  success: mock(),
};
mock.module("@/components/ui/toast", () => ({ toast }));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { testRouter } = await import("@/__tests__/helpers/router");
const { routerAtom } = await import("@/lib/routerAtom");
const { TAG_OPERATION_OVERLAY_MS } = await import("@/lib/tags");
const { TagsScreen } = await import("../TagsScreen");

let root: Page | undefined;

const settle = () => transport.settle();

let router: ReturnType<typeof testRouter>;

const render = Effect.fnUntraced(function* (url = "/tags") {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  router = testRouter(url);
  transport.client.registry.set(routerAtom, router.router);
  if (summary !== undefined) {
    transport.seed("getTagSummary", { summary });
  }
  yield* act(() => root?.show(draw(TagsScreen, {})));
  yield* act(settle);
});

const operation = (
  overrides: Partial<TagOperationView> = {}
): TagOperationView => ({
  id: "op1",
  kind: "rename",
  from: "design",
  to: "Design Systems",
  status: "running",
  total: 300,
  processed: 120,
  changed: 120,
  error: null,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  completedAt: null,
  ...overrides,
});
const tags = (...names: string[]) => ({
  isComplete: true,
  items: names.map((name, index) => ({ name, count: names.length - index })),
});
const names = () =>
  [...document.querySelectorAll("li a")].map(
    (link) => link.querySelector('[dir="auto"]')?.textContent
  );
const field = () => {
  const input = document.querySelector<HTMLInputElement>(
    'input[type="search"]'
  );
  if (!input) {
    throw new Error("No search field");
  }
  return input;
};
const find = Effect.fnUntraced(function* (text: string) {
  field().value = text;
  field().dispatchEvent(new InputEvent("input", { bubbles: true }));
  yield* act(settle);
});
const press = Effect.fnUntraced(function* (name: string, within = "button") {
  const button = [...document.querySelectorAll<HTMLElement>(within)].find(
    (element) =>
      (element.getAttribute("aria-label") ?? element.textContent) === name
  );
  if (!button) {
    throw new Error(`No ${name}`);
  }
  yield* act(() => button.click());
  yield* act(settle);
});

beforeEach(() => {
  transport.reset();
  transport.onCall(() => write());
  transport.seed("getLatestTagOperation", { operation: null });
  summary = undefined;
  write.mockClear();
  for (const said of Object.values(toast)) {
    said.mockClear();
  }
});

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      setSystemTime();
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);

it.live(
  "each row opens the menu for its own tag and uses the same tag in the link",
  () =>
    Effect.gen(function* () {
      summary = {
        isComplete: true,
        items: [
          { name: "design", count: 3 },
          { name: "web", count: 2 },
        ],
      };
      yield* render();
      yield* act(settle);
      const trigger = document.querySelector<HTMLButtonElement>(
        '[aria-label="More for web"]'
      );
      if (!trigger) {
        throw new Error("Missing web trigger");
      }
      expect(
        trigger.closest("li")?.querySelector("a")?.getAttribute("href")
      ).toContain("?tag=web");
      yield* act(() => trigger.click());
      yield* act(settle);
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      const merge = Array.from(
        document.querySelectorAll<HTMLElement>("[role=menuitem]")
      ).find((node) => node.textContent === "Merge into…");
      if (!merge) {
        throw new Error("Missing merge command");
      }
      yield* act(() => merge.click());
      yield* act(settle);
      expect(document.querySelector("[role=dialog] h2")?.textContent).toContain(
        "web"
      );
    })
);

it.live(
  "sorting by name reorders the tags and marks the selected radio option",
  () =>
    Effect.gen(function* () {
      summary = {
        isComplete: true,
        items: [
          { name: "web", count: 3 },
          { name: "design", count: 2 },
        ],
      };
      yield* render();
      const trigger = document.querySelector<HTMLButtonElement>(
        '[aria-label="Sort: Most used"]'
      );
      if (!trigger) {
        throw new Error("Missing sort trigger");
      }
      const first = () => document.querySelector("li a")?.textContent;
      expect(first()).toContain("web");
      yield* act(() => trigger.click());
      yield* act(settle);
      const byName = Array.from(
        document.querySelectorAll<HTMLElement>("[role=menuitemradio]")
      ).find((node) => node.textContent === "Name");
      if (!byName) {
        throw new Error("Missing name order");
      }
      yield* act(() => byName.click());
      yield* act(settle);
      expect(first()).toContain("design");
      expect(byName.getAttribute("aria-checked")).toBe("true");
      expect(trigger.getAttribute("aria-label")).toBe("Sort: Name");
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    })
);

it.live(
  "the field filters the tags, keeps the search in the URL and follows Back",
  () =>
    Effect.gen(function* () {
      summary = tags("web", "design", "webdev");
      yield* render("/tags?q=web");
      expect(field().value).toBe("web");
      expect(names()).toEqual(["web", "webdev"]);
      yield* find("des");
      expect(names()).toEqual(["design"]);
      expect(router.search()).toEqual({ q: "des" });
      expect(field().value).toBe("des");

      yield* act(() => router.go("/tags?q=webd"));
      yield* act(settle);
      expect(field().value).toBe("webd");
      expect(names()).toEqual(["webdev"]);

      yield* find("nothing");
      yield* press("Clear search");
      expect(field().value).toBe("");
      expect(document.activeElement).toBe(field());
      expect(router.search()).toEqual({});
      expect(names()).toHaveLength(3);
    })
);

it.live("a tag opens its cards", () =>
  Effect.gen(function* () {
    summary = tags("web");
    yield* render();
    yield* act(() => document.querySelector<HTMLElement>("li a")?.click());
    yield* act(settle);
    expect(router.pathname()).toBe("/");
    expect(router.search()).toEqual({ tag: "web" });
  })
);

it.live(
  "a merge picked in the dialog starts, closes it and shows in the list",
  () =>
    Effect.gen(function* () {
      summary = tags("web", "design");
      yield* render();
      yield* press("More for design");
      yield* press("Merge into…", "[role=menuitem]");
      yield* act(() =>
        document.querySelector<HTMLElement>("[role=option]")?.click()
      );
      const merging = operation({ kind: "merge", to: "web" });
      write.mockImplementationOnce(() => Effect.succeed(merging));
      transport.seed("getTagOperation", merging);
      yield* act(() =>
        Effect.gen(function* () {
          document
            .querySelector<HTMLButtonElement>(
              '[role=dialog] button[type="submit"]'
            )
            ?.click();
          yield* settle();
        })
      );
      expect(transport.calls.map(({ args, path }) => [path, args])).toEqual([
        ["mergeTags", { body: { from: "design", into: "web" } }],
      ]);
      expect(toast.loading).toHaveBeenCalledTimes(1);
      yield* act(() =>
        Effect.gen(function* () {
          yield* transport.reply("getLatestTagOperation", {
            operation: merging,
          });
          yield* settle();
        })
      );
      expect(names()).toEqual(["web"]);
    })
);

it.live("a change the server refuses says why in the dialog", () =>
  Effect.gen(function* () {
    summary = tags("web", "design");
    yield* render();
    yield* press("More for design");
    yield* press("Delete…", "[role=menuitem]");
    write.mockImplementationOnce(() => Effect.fail(new Error("offline")));
    yield* press("Delete tag");
    expect(
      document.querySelector("[role=dialog] [role=alert]")?.textContent
    ).toBeTruthy();
    expect(
      document.querySelector<HTMLButtonElement>(
        '[role=dialog] button[type="submit"]'
      )?.disabled
    ).toBe(false);
  })
);

it.live(
  "a finished change stops adjusting the tag list once its time is up",
  () =>
    Effect.gen(function* () {
      // The clock stands still until the overlay's time is up, so a slow render
      // can't use up the 40 ms it has left.
      const start = Date.now();
      setSystemTime(start);
      summary = tags("design");
      transport.seed("getLatestTagOperation", {
        operation: operation({
          id: "op-done",
          status: "completed",
          completedAt: start - TAG_OPERATION_OVERLAY_MS + 40,
        }),
      });
      yield* render();
      expect(names()).toEqual(["Design Systems"]);
      setSystemTime(start + 41);
      yield* act(() => Effect.sleep(120));
      expect(names()).toEqual(["design"]);
    })
);

it.live(
  "Retry on a rename that got part way merges the rest into the new name",
  () =>
    Effect.gen(function* () {
      summary = tags("design");
      transport.seed("getLatestTagOperation", {
        operation: operation({ id: "op-part" }),
      });
      transport.seed(
        "getTagOperation",
        operation({ id: "op-part", status: "failed" })
      );
      write.mockImplementationOnce(() =>
        Effect.fail(refused({ code: "TAG_EXISTS", message: "exists" }))
      );
      write.mockImplementationOnce(() =>
        Effect.succeed(operation({ id: "op2", kind: "merge" }))
      );
      yield* render();
      expect(toast.error).toHaveBeenCalledTimes(1);
      yield* act(() =>
        Effect.gen(function* () {
          toast.error.mock.calls[0]?.[1]?.action?.onClick();
          yield* settle();
        })
      );
      expect(transport.calls.map(({ args, path }) => [path, args])).toEqual([
        ["renameTag", { body: { from: "design", to: "Design Systems" } }],
        ["mergeTags", { body: { from: "design", into: "Design Systems" } }],
      ]);
    })
);
