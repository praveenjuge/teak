import { afterAll, beforeAll, mock } from "bun:test";
import { Effect } from "effect";
import { asFetch } from "@/__tests__/helpers/testDoubles";
import { englishErrors, englishTranslator } from "@/lib/englishTranslators";

export const englishUploadTranslators = {
  errors: englishErrors,
  upload: englishTranslator("hooks.upload"),
};

export const mockSetState = mock();
export const mockUseEffectCleanups: Array<() => void> = [];
export const mockFetch = mock();

mock.module("react", () => ({
  useState: (init: any) => [init, mockSetState],
  useCallback: (fn: any) => fn,
  useEffect: (fn: any) => {
    const cleanup = fn();
    if (typeof cleanup === "function") {
      mockUseEffectCleanups.push(cleanup);
    }
  },
  useRef: (init: any) => ({ current: init }),
}));

const originalFetch = global.fetch;

/**
 * `fetch` answering with what `impl` resolves to: tests describe answers
 * as `{ ok, status, headers }`, and the upload reads them as `Response`s.
 */
export const answeringWith =
  (impl: (...args: any[]) => any) =>
  async (...args: any[]): Promise<Response> => {
    const answer = await impl(...args);
    if (answer instanceof Response) {
      return answer;
    }
    return new Response(null, {
      headers: answer?.headers,
      status: answer?.status ?? 200,
    });
  };
const originalImage = global.Image;
const originalURL = global.URL;

class MockImage {
  onload: any;
  onerror: any;
  width = 0;
  height = 0;
  naturalWidth = 0;
  naturalHeight = 0;

  set src(value: string) {
    setTimeout(() => {
      if (value === "blob:url") {
        this.naturalWidth = 100;
        this.naturalHeight = 200;
        this.onload?.();
      } else {
        this.onerror?.();
      }
    }, 10);
  }
}

class MockVideo {
  muted = false;
  playsInline = false;
  preload = "";
  onloadedmetadata: any;
  onerror: any;
  videoWidth = 0;
  videoHeight = 0;

  set src(value: string) {
    setTimeout(() => {
      if (value === "blob:url") {
        this.videoWidth = 1280;
        this.videoHeight = 720;
        this.onloadedmetadata?.();
      } else {
        this.onerror?.();
      }
    }, 10);
  }
}

beforeAll(() => {
  global.fetch = asFetch(answeringWith(mockFetch));
  global.window = {} as any;
  global.document = {
    createElement: (tag: string) => (tag === "video" ? new MockVideo() : {}),
  } as any;
  global.URL = class extends originalURL {
    static override createObjectURL = mock(() => "blob:url");
    static override revokeObjectURL = mock();
  } as any;
  global.Image = MockImage as any;
});

afterAll(() => {
  global.fetch = originalFetch;
  global.Image = originalImage;
  global.URL = originalURL;
});

/** Upload steps over Promise mocks, as the Effects the hook takes. */
export const viaPromises = <D extends object>(dependencies: D): any =>
  Object.fromEntries(
    Object.entries(dependencies).map(([name, step]) => [
      name,
      (...args: unknown[]) =>
        Effect.tryPromise({
          try: async () =>
            await (step as (...a: unknown[]) => unknown)(...args),
          catch: (error) => error,
        }),
    ])
  );
