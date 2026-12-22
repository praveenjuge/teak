import {
  afterEach,
  beforeEach,
  expect,
  jest,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";
import { refused } from "@/__tests__/helpers/v1Refusal";
import type { TagOperationView } from "@/lib/tags";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface Summary {
  isComplete: boolean;
  items: { count: number; label?: string; name: string }[];
}
let summary: Summary | null | undefined;
const requestSummary = mock(async () => null);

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

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { testRouter } = await import("@/__tests__/helpers/router");
const { routerAtom } = await import("@/lib/routerAtom");
const { EffectView } = await import("@/components/ui/EffectView");
const { TAG_OPERATION_OVERLAY_MS } = await import("@/lib/tags");
const { TagsScreen } = await import("../TagsScreen");

let root: Root | undefined;

const settle = () => transport.settle();

let router: ReturnType<typeof testRouter>;

const render = async (url = "/tags") => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  router = testRouter(url);
  await router.load();
  transport.client.registry.set(routerAtom, router);
  if (summary !== undefined) {
    transport.seed("getTagSummary", { summary });
  }
  await act(() =>
    root?.render(
      <transport.Provider>
        <EffectView component={TagsScreen} props={{}} />
      </transport.Provider>
    )
  );
  await act(settle);
};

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
const find = async (text: string) => {
  field().value = text;
  field().dispatchEvent(new InputEvent("input", { bubbles: true }));
  await act(settle);
};
const press = async (name: string, within = "button") => {
  const button = [...document.querySelectorAll<HTMLElement>(within)].find(
    (element) =>
      (element.getAttribute("aria-label") ?? element.textContent) === name
  );
  if (!button) {
    throw new Error(`No ${name}`);
  }
  await act(() => button.click());
  await act(settle);
};

beforeEach(() => {
  transport.reset();
  transport.onCall(() => requestSummary());
  transport.seed("getLatestTagOperation", { operation: null });
  summary = undefined;
  requestSummary.mockClear();
  for (const said of Object.values(toast)) {
    said.mockClear();
  }
});

afterEach(async () => {
  setSystemTime();
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

test("asks for the first snapshot when there is none", async () => {
  summary = null;
  await render();
  expect(requestSummary).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[aria-label="Loading tags"]')).not.toBeNull();
});

const errorText = () =>
  document.querySelector('[role="alert"]')?.textContent ?? null;
const advance = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
  });

test("says the tags couldn't load once asking for them keeps failing, and Try again asks again", async () => {
  jest.useFakeTimers();
  try {
    summary = null;
    requestSummary.mockImplementation(() => Promise.reject(new Error("down")));
    await render();
    await advance(0);
    expect(requestSummary).toHaveBeenCalledTimes(1);
    expect(errorText()).toBeNull();

    await advance(5000);
    expect(requestSummary).toHaveBeenCalledTimes(2);
    expect(errorText()).toBe("Couldn't load your tags.Try again");
    expect(document.querySelector('[aria-label="Loading tags"]')).toBeNull();

    // No more silent retries; Try again asks once more.
    await advance(60_000);
    expect(requestSummary).toHaveBeenCalledTimes(2);
    const retry = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again"
    );
    await act(async () => retry?.click());
    expect(requestSummary).toHaveBeenCalledTimes(3);
  } finally {
    requestSummary.mockImplementation(async () => null);
    await act(settle);
    jest.useRealTimers();
  }
});

test("a request that never brings the tags stops the skeleton too", async () => {
  jest.useFakeTimers();
  try {
    summary = null;
    await render();
    await advance(45_000);
    expect(requestSummary).toHaveBeenCalledTimes(1);
    await advance(5000);
    expect(requestSummary).toHaveBeenCalledTimes(2);
    expect(errorText()).toBeNull();
    await advance(45_000);
    expect(errorText()).toBe("Couldn't load your tags.Try again");
  } finally {
    jest.useRealTimers();
  }
});

test("each row opens the menu for its own tag and uses the same tag in the link", async () => {
  summary = {
    isComplete: true,
    items: [
      { name: "design", count: 3 },
      { name: "web", count: 2 },
    ],
  };
  await render();
  await act(settle);
  const trigger = document.querySelector<HTMLButtonElement>(
    '[aria-label="More for web"]'
  );
  if (!trigger) {
    throw new Error("Missing web trigger");
  }
  expect(
    trigger.closest("li")?.querySelector("a")?.getAttribute("href")
  ).toContain("?tag=web");
  await act(() => trigger.click());
  await act(settle);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const merge = Array.from(
    document.querySelectorAll<HTMLElement>("[role=menuitem]")
  ).find((node) => node.textContent === "Merge into…");
  if (!merge) {
    throw new Error("Missing merge command");
  }
  await act(() => merge.click());
  await act(settle);
  expect(document.querySelector("[role=dialog] h2")?.textContent).toContain(
    "web"
  );
});

test("sorting by name reorders the tags and marks the selected radio option", async () => {
  summary = {
    isComplete: true,
    items: [
      { name: "web", count: 3 },
      { name: "design", count: 2 },
    ],
  };
  await render();
  const trigger = document.querySelector<HTMLButtonElement>(
    '[aria-label="Sort: Most used"]'
  );
  if (!trigger) {
    throw new Error("Missing sort trigger");
  }
  const first = () => document.querySelector("li a")?.textContent;
  expect(first()).toContain("web");
  await act(() => trigger.click());
  await act(settle);
  const byName = Array.from(
    document.querySelectorAll<HTMLElement>("[role=menuitemradio]")
  ).find((node) => node.textContent === "Name");
  if (!byName) {
    throw new Error("Missing name order");
  }
  await act(() => byName.click());
  await act(settle);
  expect(first()).toContain("design");
  expect(byName.getAttribute("aria-checked")).toBe("true");
  expect(trigger.getAttribute("aria-label")).toBe("Sort: Name");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("the field filters the tags, keeps the search in the URL and follows Back", async () => {
  summary = tags("web", "design", "webdev");
  await render("/tags?q=web");
  expect(field().value).toBe("web");
  expect(names()).toEqual(["web", "webdev"]);
  await find("des");
  expect(names()).toEqual(["design"]);
  expect(router.state.location.search).toEqual({ q: "des" });
  expect(field().value).toBe("des");

  await act(() => router.navigate({ href: "/tags?q=webd" }));
  await act(settle);
  expect(field().value).toBe("webd");
  expect(names()).toEqual(["webdev"]);

  await find("nothing");
  await press("Clear search");
  expect(field().value).toBe("");
  expect(document.activeElement).toBe(field());
  expect(router.state.location.search).toEqual({});
  expect(names()).toHaveLength(3);
});

test("a tag opens its cards", async () => {
  summary = tags("web");
  await render();
  await act(() => document.querySelector<HTMLElement>("li a")?.click());
  await act(settle);
  expect(router.state.location.pathname).toBe("/");
  expect(router.state.location.search).toEqual({ tag: "web" });
});

test("a merge picked in the dialog starts, closes it and shows in the list", async () => {
  summary = tags("web", "design");
  await render();
  await press("More for design");
  await press("Merge into…", "[role=menuitem]");
  await act(() =>
    document.querySelector<HTMLElement>("[role=option]")?.click()
  );
  const merging = operation({ kind: "merge", to: "web" });
  requestSummary.mockImplementationOnce(async () => merging as never);
  transport.seed("getTagOperation", merging);
  await act(async () => {
    document
      .querySelector<HTMLButtonElement>('[role=dialog] button[type="submit"]')
      ?.click();
    await settle();
  });
  expect(transport.calls.map(({ args, path }) => [path, args])).toEqual([
    ["mergeTags", { body: { from: "design", into: "web" } }],
  ]);
  expect(toast.loading).toHaveBeenCalledTimes(1);
  await act(async () => {
    await transport.reply("getLatestTagOperation", { operation: merging });
    await settle();
  });
  expect(names()).toEqual(["web"]);
});

test("a change the server refuses says why in the dialog", async () => {
  summary = tags("web", "design");
  await render();
  await press("More for design");
  await press("Delete…", "[role=menuitem]");
  requestSummary.mockImplementationOnce(() =>
    Promise.reject(new Error("offline"))
  );
  await press("Delete tag");
  expect(
    document.querySelector("[role=dialog] [role=alert]")?.textContent
  ).toBeTruthy();
  expect(
    document.querySelector<HTMLButtonElement>(
      '[role=dialog] button[type="submit"]'
    )?.disabled
  ).toBe(false);
});

test("a finished change stops adjusting the tag list once its time is up", async () => {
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
  await render();
  expect(names()).toEqual(["Design Systems"]);
  setSystemTime(start + 41);
  await act(() => new Promise((resolve) => setTimeout(resolve, 120)));
  expect(names()).toEqual(["design"]);
});

test("Retry on a rename that got part way merges the rest into the new name", async () => {
  summary = tags("design");
  transport.seed("getLatestTagOperation", {
    operation: operation({ id: "op-part" }),
  });
  transport.seed(
    "getTagOperation",
    operation({ id: "op-part", status: "failed" })
  );
  requestSummary.mockImplementationOnce(() =>
    Promise.reject(refused({ code: "TAG_EXISTS", message: "exists" }))
  );
  requestSummary.mockImplementationOnce(
    async () => operation({ id: "op2", kind: "merge" }) as never
  );
  await render();
  expect(toast.error).toHaveBeenCalledTimes(1);
  await act(async () => {
    toast.error.mock.calls[0]?.[1]?.action?.onClick();
    await settle();
  });
  expect(transport.calls.map(({ args, path }) => [path, args])).toEqual([
    ["renameTag", { body: { from: "design", to: "Design Systems" } }],
    ["mergeTags", { body: { from: "design", into: "Design Systems" } }],
  ]);
});
