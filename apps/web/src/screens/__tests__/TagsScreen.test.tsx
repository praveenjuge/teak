import { afterEach, beforeEach, expect, jest, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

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

mock.module("../../hooks/useTagOperations", () => ({
  useTagOperations: () => ({ latest: null, operation: null, start: mock() }),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TestRouter, testRouter } = await import("@/__tests__/helpers/router");
const { TagsScreen } = await import("../TagsScreen");

let root: Root | undefined;

const settle = () => transport.settle();

const render = async (
  props: Partial<Parameters<typeof TagsScreen>[0]> = {}
) => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  if (summary !== undefined) {
    transport.seed("getTagSummary", { summary });
  }
  await act(() =>
    root?.render(
      <TestRouter router={testRouter("/tags")}>
        <transport.Provider>
          <TagsScreen {...props} />
        </transport.Provider>
      </TestRouter>
    )
  );
  await act(settle);
};

beforeEach(() => {
  transport.reset();
  transport.onCall(() => requestSummary());
  summary = undefined;
  requestSummary.mockClear();
});

afterEach(async () => {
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
