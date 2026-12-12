import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { Cause, Effect, Exit, Fiber } from "effect";

const wasmCompile = (
  WebAssembly as unknown as {
    compile: (bytes: BufferSource) => Promise<WebAssembly.Module>;
  }
).compile;

type WasmImport = WebAssembly.Module | string;

const resolveWasmModule = (mod: WasmImport) =>
  Effect.gen(function* () {
    if (typeof mod !== "string") {
      return mod;
    }
    const bun = (
      globalThis as {
        Bun?: {
          file: (path: string) => { arrayBuffer: () => Promise<ArrayBuffer> };
        };
      }
    ).Bun;
    if (!bun) {
      return yield* Effect.fail(
        new Cause.UnknownError(new Error("wasm_module_unresolvable"))
      );
    }
    const bytes = yield* Effect.tryPromise(() => bun.file(mod).arrayBuffer());
    return yield* Effect.tryPromise(() => wasmCompile(bytes));
  });

const initialize = Effect.gen(function* () {
  const resvg = yield* Effect.tryPromise(() => import("@resvg/resvg-wasm"));
  const module = yield* resolveWasmModule(resvgWasm);
  yield* Effect.tryPromise(() => resvg.initWasm(module));
  return resvg;
});

// Initialization belongs to the isolate. Interrupting one render must not
// start a second initWasm while another render still awaits the first.
let initializing:
  | Fiber.Fiber<
      Effect.Success<typeof initialize>,
      Effect.Error<typeof initialize>
    >
  | undefined;
const ensureResvg = Effect.suspend(() => {
  if (initializing) {
    return Fiber.join(initializing);
  }
  const fiber = Effect.runFork(initialize);
  initializing = fiber;
  fiber.addObserver((exit) => {
    if (Exit.isFailure(exit) && initializing === fiber) {
      initializing = undefined;
    }
  });
  return Fiber.join(fiber);
});

const resource = <A extends { free: () => void }>(make: () => A) =>
  Effect.acquireRelease(Effect.try(make), (value) =>
    Effect.sync(() => value.free())
  );

const MAX_SVG_RENDER_EDGE = 2048;
/**
 * The longest a one-pixel strip may be drawn: a thin rule's long side, at
 * four bytes a pixel.
 */
const MAX_SVG_STRIP_EDGE = 65_536;

export const renderSvgToPng = (
  svgText: string,
  maxEdge = MAX_SVG_RENDER_EDGE
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { Resvg } = yield* ensureResvg;
      const font = { defaultFontFamily: "sans-serif", loadSystemFonts: false };
      const natural = yield* resource(() => new Resvg(svgText, { font }));
      const naturalWidth = natural.width;
      const naturalHeight = natural.height;
      const longestEdge = Math.max(naturalWidth, naturalHeight);
      if (!(longestEdge >= 1 && Number.isFinite(longestEdge))) {
        return yield* Effect.fail(
          new Cause.UnknownError(new Error("svg_render_failed"))
        );
      }
      const boundedMaxEdge = Math.max(
        1,
        Math.min(MAX_SVG_RENDER_EDGE, Math.round(maxEdge))
      );
      // One scale for both sides, from the longest. A side under half a pixel
      // rounds to zero and resvg refuses it, so a thin rule (1200×4 at 64 px)
      // keeps a short side of one pixel and a long side past `maxEdge`; one so
      // thin that its strip would be millions of pixels long fails instead.
      const shortestEdge = Math.min(naturalWidth, naturalHeight);
      let zoom = Math.min(1, boundedMaxEdge / longestEdge);
      if (shortestEdge * zoom < 1) {
        zoom = 1 / shortestEdge;
      }
      if (!(longestEdge * zoom <= MAX_SVG_STRIP_EDGE)) {
        return yield* Effect.fail(
          new Cause.UnknownError(new Error("svg_render_failed"))
        );
      }
      const renderer =
        zoom === 1
          ? natural
          : yield* resource(
              () =>
                new Resvg(svgText, {
                  font,
                  fitTo: { mode: "zoom", value: zoom },
                })
            );
      const image = yield* resource(() => renderer.render());
      return yield* Effect.try(() => ({
        bytes: new Uint8Array(image.asPng()),
        height: image.height,
        originalHeight: naturalHeight,
        originalWidth: naturalWidth,
        width: image.width,
      }));
    })
  );
