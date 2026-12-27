import { afterAll, beforeAll, mock } from "bun:test";
import { Effect } from "effect";
import { asFetch } from "@/__tests__/helpers/testDoubles";
import { englishErrors, englishTranslator } from "@/lib/englishTranslators";

export const englishUploadTranslators = {
  errors: englishErrors,
  upload: englishTranslator("hooks.upload"),
};

export const mockFetch = mock();

const originalFetch = global.fetch;

/** Calls a fake that answers now, throws, or answers a Promise. */
const calling = (step: (...args: any[]) => any, args: unknown[]) =>
  Effect.tryPromise({
    try: () => Promise.try(step, ...args),
    catch: (error) => error,
  });

export const answeringWith =
  (impl: (...args: any[]) => any) =>
  (...args: any[]): Promise<Response> =>
    Effect.runPromise(
      Effect.map(calling(impl, args), (answer) =>
        answer instanceof Response
          ? answer
          : new Response(null, {
              headers: answer?.headers,
              status: answer?.status ?? 200,
            })
      )
    );

beforeAll(() => {
  global.fetch = asFetch(answeringWith(mockFetch));
});

afterAll(() => {
  global.fetch = originalFetch;
});

export const viaPromises = <D extends object>(dependencies: D): any =>
  Object.fromEntries(
    Object.entries(dependencies).map(([name, step]) => [
      name,
      (...args: unknown[]) =>
        calling(step as (...a: unknown[]) => unknown, args),
    ])
  );
