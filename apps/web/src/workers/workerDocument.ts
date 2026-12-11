// `decode-named-character-reference` (imported by @teak/shared/markdownTokens)
// resolves to its DOM build in the browser, which makes an element when it
// loads. Workers have no `document`, so this stands in for it: the worker
// only lexes, and entities are decoded while rendering, on the page.
if (typeof document === "undefined") {
  Object.assign(globalThis, {
    document: {
      createElement: () => ({}),
    },
  });
}
