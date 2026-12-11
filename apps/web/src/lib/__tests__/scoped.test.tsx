import { describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import {
  after,
  attempt,
  listen,
  Rejected,
  runInScope,
  useScoped,
  whenIdle,
} from "../scoped";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");

describe("scoped Effects", () => {
  test("a listener stays until its Scope closes", () => {
    const target = new EventTarget();
    let heard = 0;
    const close = runInScope(listen(target, "ping", () => heard++));
    target.dispatchEvent(new Event("ping"));
    close();
    target.dispatchEvent(new Event("ping"));
    expect(heard).toBe(1);
  });

  test("a timer that hasn't fired is dropped with its Scope", async () => {
    let fired = false;
    const close = runInScope(
      after(5, () => {
        fired = true;
      })
    );
    close();
    await Bun.sleep(20);
    expect(fired).toBe(false);
  });

  test("useScoped closes the last run when deps change and on unmount", async () => {
    const log: string[] = [];
    function Probe({ value }: { value: number }) {
      useScoped(
        () =>
          Effect.acquireRelease(
            Effect.sync(() => log.push(`open ${value}`)),
            () => Effect.sync(() => log.push(`close ${value}`))
          ),
        [value]
      );
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(() => root.render(<Probe value={1} />));
    await act(() => root.render(<Probe value={2} />));
    await act(() => root.unmount());
    expect(log).toEqual(["open 1", "close 1", "open 2", "close 2"]);
  });

  test("whenIdle ignores a failing preload", async () => {
    const close = runInScope(whenIdle(Effect.fail("offline")));
    await Bun.sleep(250);
    close();
  });

  test("attempt keeps what the promise rejected with", async () => {
    const cause = new Error("refused");
    const result = await Effect.runPromise(
      Effect.flip(attempt(() => Promise.reject(cause)))
    );
    expect(result).toBeInstanceOf(Rejected);
    expect(result.cause).toBe(cause);
  });
});
