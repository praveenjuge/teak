import { afterEach, beforeEach, describe, expect, mock } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";

const toastLoading = mock();
const toastSuccess = mock();
const toastError = mock();

mock.module("@/components/ui/toast", () => ({
  toast: {
    loading: toastLoading,
    success: toastSuccess,
    error: toastError,
  },
}));

const { Effect } = await import("effect");
const cardClipboard = await import("../cardClipboard");
const copyCardContentToClipboard = (
  ...args: Parameters<typeof cardClipboard.copyCardContentToClipboard>
) => Effect.runPromise(cardClipboard.copyCardContentToClipboard(...args));

const originalNavigator = globalThis.navigator;
const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;

function setClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText,
      },
    },
  });
}

describe("copyCardContentToClipboard", () => {
  beforeEach(() => {
    toastLoading.mockReset();
    toastSuccess.mockReset();
    toastError.mockReset();
    console.error = mock(() => undefined);
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: originalNavigator,
    });
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
  });

  it.live("copies text content successfully", () =>
    Effect.gen(function* () {
      const writeText = mock((_text: string) => Promise.resolve());
      setClipboard(writeText);

      yield* Effect.promise(() => copyCardContentToClipboard("hello", false));

      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith("hello");
      expect(toastSuccess).toHaveBeenCalledWith("Copied to clipboard");
    })
  );

  it.live(
    "a text copy that works on its second try says it copied, not that a link was",
    () =>
      Effect.gen(function* () {
        const writeText = mock((_text: string) =>
          writeText.mock.calls.length === 1
            ? Promise.reject(new Error("Document is not focused."))
            : Promise.resolve()
        );
        setClipboard(writeText);

        yield* Effect.promise(() =>
          copyCardContentToClipboard("some note text", false)
        );

        expect(writeText).toHaveBeenCalledTimes(2);
        expect(toastSuccess).toHaveBeenCalledWith("Copied to clipboard");
        expect(toastSuccess).not.toHaveBeenCalledWith(
          "Link copied to clipboard",
          expect.anything()
        );
      })
  );

  it.live("a text copy that keeps failing says so", () =>
    Effect.gen(function* () {
      const writeText = mock((_text: string) =>
        Promise.reject(new Error("not allowed"))
      );
      setClipboard(writeText);

      yield* Effect.promise(() =>
        copyCardContentToClipboard("some note text", false)
      );

      expect(writeText).toHaveBeenCalledTimes(2);
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledWith("Failed to copy to clipboard");
    })
  );

  it.live(
    "copies the link, not an error page, when the image fails to load",
    () =>
      Effect.gen(function* () {
        // Like a browser, the clipboard waits for each item's data.
        const write = mock((items: { items: Record<string, unknown> }[]) =>
          Promise.all(items.flatMap((item) => Object.values(item.items))).then(
            () => undefined
          )
        );
        const writeText = mock((_text: string) => Promise.resolve());
        Object.defineProperty(globalThis, "navigator", {
          configurable: true,
          value: { clipboard: { write, writeText } },
        });
        Object.assign(globalThis, {
          ClipboardItem: class {
            readonly items: Record<string, unknown>;
            constructor(items: Record<string, unknown>) {
              this.items = items;
            }
          },
        });
        globalThis.fetch = mock(() =>
          Promise.resolve(
            new Response("<h1>Not found</h1>", {
              headers: { "Content-Type": "text/html" },
              status: 404,
            })
          )
        ) as unknown as typeof fetch;

        yield* Effect.promise(() =>
          copyCardContentToClipboard("https://files.test/a.png", true)
        );

        expect(write).toHaveBeenCalledTimes(1);
        expect(writeText).toHaveBeenCalledWith("https://files.test/a.png");
        expect(toastSuccess).toHaveBeenCalledWith("Link copied to clipboard", {
          id: "copy-image",
        });
      })
  );

  it.live(
    "starts the clipboard write before anything is awaited, as Safari needs",
    () =>
      Effect.gen(function* () {
        const order: string[] = [];
        let releaseUrl: (url: string) => void = () => undefined;
        const url = new Promise<string>((resolve) => {
          releaseUrl = resolve;
        });
        const write = mock((items: { items: Record<string, unknown> }[]) => {
          order.push("write");
          return Promise.all(
            items.flatMap((item) => Object.values(item.items))
          ).then(() => undefined);
        });
        Object.defineProperty(globalThis, "navigator", {
          configurable: true,
          value: { clipboard: { write, writeText: mock() } },
        });
        Object.assign(globalThis, {
          ClipboardItem: class {
            readonly items: Record<string, unknown>;
            constructor(items: Record<string, unknown>) {
              this.items = items;
            }
          },
        });
        const png = new Blob(["png"], { type: "image/png" });
        globalThis.fetch = mock(() => {
          order.push("fetch");
          return Promise.resolve(new Response(png));
        }) as unknown as typeof fetch;

        const copying = copyCardContentToClipboard(
          Effect.promise(() => url),
          true
        );
        expect(order).toEqual(["write"]);
        releaseUrl("https://files.test/a.png");
        yield* Effect.promise(() => copying);

        expect(order).toEqual(["write", "fetch"]);
        const [[[item]]] = write.mock.calls as unknown as [
          [{ items: Record<string, Promise<Blob>> }[]],
        ][];
        expect(Object.keys(item.items)).toEqual(["image/png"]);
        const copied = yield* Effect.promise(() => item.items["image/png"]);
        expect(copied.type).toBe("image/png");
        expect(yield* Effect.promise(() => copied.text())).toBe("png");
        expect(toastSuccess).toHaveBeenCalledWith("Image copied to clipboard", {
          id: "copy-image",
        });
      })
  );
});
