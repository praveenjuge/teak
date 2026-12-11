import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useSingleFlight } = await import("../useSingleFlight");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
});

async function renderSingleFlight(
  action: (value: string) => Effect.Effect<void, unknown>
) {
  let current = {} as ReturnType<typeof useSingleFlight<[string], unknown>>;
  function Harness() {
    current = useSingleFlight(action);
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(() => root?.render(<Harness />));
  return () => current;
}

const deferred = () => {
  const settle: { reject?: (error: Error) => void; resolve?: () => void } = {};
  const promise = new Promise<void>((resolve, reject) => {
    settle.resolve = resolve;
    settle.reject = reject;
  });
  return {
    effect: Effect.tryPromise({ try: () => promise, catch: (error) => error }),
    reject: (error: Error) => settle.reject?.(error),
    resolve: () => settle.resolve?.(),
  };
};

const flush = () => act(() => Effect.runPromise(Effect.sleep("1 millis")));

test("ignores a second call while the first is in flight", async () => {
  const pending = deferred();
  const action = mock((_value: string) => pending.effect);
  const flight = await renderSingleFlight(action);
  const [run] = flight();

  await act(() => {
    run("a");
    run("b");
  });
  expect(action).toHaveBeenCalledTimes(1);
  expect(action).toHaveBeenCalledWith("a");
  expect(flight()[1]).toBe(true);

  pending.resolve();
  await flush();
  expect(flight()[1]).toBe(false);
});

test("runs again once a run has failed", async () => {
  const pending = deferred();
  const action = mock((_value: string) => pending.effect);
  const flight = await renderSingleFlight(action);

  await act(() => {
    flight()[0]("a");
  });
  pending.reject(new Error("offline"));
  await flush();
  expect(flight()[1]).toBe(false);

  action.mockImplementation(() => Effect.void);
  await act(() => {
    flight()[0]("b");
  });
  expect(action).toHaveBeenCalledTimes(2);
  expect(action).toHaveBeenLastCalledWith("b");
});
