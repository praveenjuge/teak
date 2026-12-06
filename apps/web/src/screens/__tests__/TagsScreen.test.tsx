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

// The real hooks, over a fake app API: the tag list reads as `summary`, and
// asking for a new one goes to `requestSummary`.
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

// Lets the tag list's read reach the screen. On a fake clock, the cache's
// timers run by moving it on by nothing.
const settle = () => transport.settle();

const render = async (
  props: Partial<Parameters<typeof TagsScreen>[0]> = {}
) => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  if (summary !== undefined) {
    transport.seed("tags:listTagSummary", summary);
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
    // What the last write set off runs on the fake clock before it goes.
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
