import { afterEach, expect, setSystemTime, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { useNow } = await import("../useNow");

let root: Root | undefined;
let now = 0;

function Harness({ until }: { until: number }) {
  now = useNow({ until: [until] });
  return null;
}

const wait = (ms: number) =>
  act(() => new Promise((resolve) => setTimeout(resolve, ms)));

afterEach(async () => {
  setSystemTime();
  await act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.innerHTML = "";
});

test("a deadline still ahead when its timer fires is waited for again", async () => {
  // The clock stands still, so the first timer fires before the deadline.
  const start = Date.now();
  setSystemTime(start);
  root = createRoot(document.createElement("div"));
  await act(() => {
    root?.render(<Harness until={start + 10} />);
  });
  expect(now).toBe(start);

  await wait(40);
  expect(now).toBe(start);

  setSystemTime(start + 11);
  await wait(40);
  expect(now).toBe(start + 11);
});
