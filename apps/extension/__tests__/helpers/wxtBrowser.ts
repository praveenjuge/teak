import { mock } from "bun:test";

// `wxt/browser` takes `globalThis.chrome` once, at import. The tests swap in
// their own stand-in per test, so `browser` reads whichever is current.
mock.module("wxt/browser", () => ({
  browser: new Proxy(
    {},
    {
      get: (_target, key) => Reflect.get(globalThis.chrome ?? {}, key),
      has: (_target, key) => key in (globalThis.chrome ?? {}),
    }
  ),
}));
