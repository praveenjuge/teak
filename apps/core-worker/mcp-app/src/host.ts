import * as Effect from "effect/Effect";
import type { HostBridge, HostContext } from "./bridge";

export const applyHostContext = (context: HostContext | undefined) => {
  const root = document.documentElement;
  if (context?.theme) {
    root.dataset.theme = context.theme;
    root.style.colorScheme = context.theme;
  }
  for (const [name, value] of Object.entries(
    context?.styles?.variables ?? {}
  )) {
    if (name.startsWith("--") && typeof value === "string") {
      root.style.setProperty(name, value);
    }
  }
  const fonts = context?.styles?.css?.fonts;
  if (fonts && !document.getElementById("host-fonts")) {
    const style = document.createElement("style");
    style.id = "host-fonts";
    style.textContent = fonts;
    document.head.append(style);
  }
};

/** Tells the host the view's size whenever it changes, until the scope closes. */
export const reportSize = (bridge: HostBridge) =>
  Effect.gen(function* () {
    let width = 0;
    let height = 0;
    let frame: number | undefined;
    const measure = () => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        const root = document.documentElement;
        const previous = root.style.height;
        root.style.height = "max-content";
        const nextHeight = Math.ceil(root.getBoundingClientRect().height);
        root.style.height = previous;
        const nextWidth = Math.ceil(window.innerWidth);
        if (nextWidth !== width || nextHeight !== height) {
          width = nextWidth;
          height = nextHeight;
          bridge.sendSizeChanged({ height, width });
        }
      });
    };
    const observer = yield* Effect.acquireRelease(
      Effect.sync(() => new ResizeObserver(measure)),
      (made) =>
        Effect.sync(() => {
          made.disconnect();
          if (frame !== undefined) {
            cancelAnimationFrame(frame);
          }
        })
    );
    measure();
    observer.observe(document.documentElement);
    observer.observe(document.body);
  });
