import { type FilesErrorCode, FilesOpError } from "@teak/files-protocol";

interface FetchFake {
  fetch: (url: string, init: RequestInit) => Response | Promise<Response>;
}

/** The op a `CoreOps` method runs: `embedUpsert` runs `embed-upsert`. */
export const opOfMethod = (method: string): string =>
  method.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);

/**
 * A `CORE` fake built from one that answers HTTP: each `CoreOps` method
 * reaches its `fetch` as a POST of `{ op, params }` and answers an envelope
 * (`filesSuccessEnvelope`, or `{ ok: false, error }`), which becomes the op's
 * result or a thrown `FilesOpError`.
 */
export const coreOps = <F extends FetchFake>(fake: F): F =>
  new Proxy(fake, {
    get: (target, property, receiver) =>
      property in target || typeof property !== "string"
        ? Reflect.get(target, property, receiver)
        : async (params: unknown): Promise<any> => {
            const response = await target.fetch("https://core-worker/ops", {
              body: JSON.stringify({ op: opOfMethod(property), params }),
              method: "POST",
            });
            const envelope = (await response.json().catch(() => null)) as {
              data?: unknown;
              error?: { code?: string; message?: string; retryable?: boolean };
              ok?: boolean;
            } | null;
            if (envelope?.ok && response.ok) {
              return envelope.data;
            }
            throw new FilesOpError({
              code: (envelope?.error?.code ?? "INTERNAL") as FilesErrorCode,
              detail: envelope?.error?.message,
              retryable: envelope?.error?.retryable ?? true,
            });
          },
  });

/**
 * A bucket that answers `body` for every key it is asked for, recording the
 * keys read and written.
 */
export const bucketServing = (body = "") => {
  const read: string[] = [];
  const written: string[] = [];
  const bucket = {
    get: (key: string) => {
      read.push(key);
      const bytes = new TextEncoder().encode(body);
      return Promise.resolve({
        body: new Response(bytes).body,
        size: bytes.length,
      });
    },
    put: (key: string, value: ArrayBuffer | Uint8Array) => {
      written.push(key);
      return Promise.resolve({ httpEtag: '"e"', key, size: value.byteLength });
    },
  } as unknown as R2Bucket;
  return { bucket, read, written };
};
