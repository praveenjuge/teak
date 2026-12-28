import { deflateSync } from "node:zlib";
import { Cause, Effect, Semaphore } from "effect";
import { tryCall } from "../boundary/call";
import type { ObjectGates } from "../deletionGate";
import { ObjectDeletionGate } from "../objectDeletionGate";

const pngChunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  const typed = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, Bun.hash.crc32(typed));
  return out;
};

export const makePng = (
  width: number,
  height: number,
  rgba: [number, number, number, number] = [255, 0, 0, 255]
): Uint8Array => {
  const rowLength = 1 + width * 4;
  const raw = new Uint8Array(rowLength * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowLength;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = rowStart + 1 + x * 4;
      raw[offset] = rgba[0];
      raw[offset + 1] = rgba[1];
      raw[offset + 2] = rgba[2];
      raw[offset + 3] = rgba[3];
    }
  }

  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

export interface FakeStoredObject {
  bytes: Uint8Array | null;
  httpMetadata?: Record<string, string>;
  uploadedAt?: number;
}

interface PutRecord {
  bytes: Uint8Array;
  httpMetadata?: Record<string, string>;
  key: string;
}

const asBody = (bytes: Uint8Array) => {
  const copy =
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
      ? bytes
      : bytes.slice();
  return {
    // A real ReadableStream, as R2 gives: export archives stream it into a zip.
    body: new Response(new Uint8Array(copy)).body as ReadableStream,
    arrayBuffer: () =>
      Effect.runPromise(
        Effect.sync(
          () =>
            copy.buffer.slice(
              copy.byteOffset,
              copy.byteOffset + copy.byteLength
            ) as ArrayBuffer
        )
      ),
    text: () =>
      Effect.runPromise(Effect.sync(() => new TextDecoder().decode(copy))),
    json: () =>
      Effect.runPromise(
        Effect.sync(() => JSON.parse(new TextDecoder().decode(copy)))
      ),
  };
};

// Hashing a 24 MiB object in JS takes most of a second, and a busy CI runner
// pushed a test that stored and read one past its timeout, so FakeBucket
// hashes only when a caller reads `httpEtag`.
export const fakeHttpEtag = (bytes: Uint8Array): string => {
  let hash = 0x81_1c_9d_c5;
  for (const byte of bytes) {
    // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a hashing is bitwise by nature.
    hash ^= byte;
    // biome-ignore lint/suspicious/noBitwiseOperators: force unsigned comparison via shift.
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return `"${hash.toString(16)}-${bytes.length.toString(16)}"`;
};

export const readFixture = (path: string): Effect.Effect<Uint8Array, unknown> =>
  Effect.promise(() => Bun.file(path).bytes());

export class FakeBucket {
  deleteBatches: string[][] = [];
  listCalls = 0;
  objects = new Map<string, FakeStoredObject>();
  puts: PutRecord[] = [];
  multipartCompletions: Array<{ key: string; bytes: Uint8Array }> = [];
  failKeys = new Set<string>();
  failMultipartPartOnce = new Set<number>();
  multipartUploads = new Map<
    string,
    {
      key: string;
      options?: { httpMetadata?: Record<string, string> };
      parts: Map<number, Uint8Array>;
    }
  >();

  get(
    key: string,
    options?: {
      onlyIf?: Headers | Record<string, unknown>;
      range?: { offset?: number; length?: number };
    }
  ) {
    if (this.failKeys.has(key)) {
      return null;
    }
    const stored = this.objects.get(key);
    if (!stored?.bytes) {
      return null;
    }
    const bytes = stored.bytes;
    // Like R2, a held If-None-Match answers the object without its body.
    const onlyIf = options?.onlyIf;
    if (
      onlyIf instanceof Headers &&
      onlyIf.get("if-none-match") === fakeHttpEtag(bytes)
    ) {
      return {
        size: bytes.length,
        httpEtag: fakeHttpEtag(bytes),
        httpMetadata: stored.httpMetadata,
      };
    }
    let slice = bytes;
    const range = options?.range;
    if (range?.offset !== undefined || range?.length !== undefined) {
      const start = range.offset ?? 0;
      const end =
        range.length === undefined ? slice.length : start + range.length;
      slice = slice.subarray(start, Math.min(end, slice.length));
    }
    return {
      ...asBody(slice),
      // R2 reports the full object size even on ranged gets.
      size: bytes.length,
      get httpEtag() {
        return fakeHttpEtag(bytes);
      },
      httpMetadata: stored.httpMetadata,
    };
  }

  head(key: string) {
    const stored = this.objects.get(key);
    if (!stored) {
      return null;
    }
    const { bytes } = stored;
    return {
      key,
      size: bytes?.length ?? 0,
      get httpEtag() {
        return bytes ? fakeHttpEtag(bytes) : "";
      },
      httpMetadata: stored.httpMetadata,
      uploaded: new Date(stored.uploadedAt ?? 0),
    };
  }

  put(
    key: string,
    value: Blob | Uint8Array | ReadableStream | string,
    options?: { httpMetadata?: Record<string, string> }
  ) {
    return Effect.runPromise(
      Effect.gen({ self: this }, function* () {
        let bytes: Uint8Array;
        if (typeof value === "string") {
          bytes = new TextEncoder().encode(value);
        } else if (value instanceof Uint8Array) {
          bytes = value.slice();
        } else {
          bytes = new Uint8Array(
            yield* Effect.promise(() => new Response(value).arrayBuffer())
          );
        }
        this.puts.push({ key, bytes, httpMetadata: options?.httpMetadata });
        this.objects.set(key, { bytes, httpMetadata: options?.httpMetadata });
        return {
          get httpEtag() {
            return fakeHttpEtag(bytes);
          },
        };
      })
    );
  }

  delete(key: string | string[]) {
    if (Array.isArray(key)) {
      this.deleteBatches.push([...key]);
      for (const single of key) {
        this.objects.delete(single);
      }
      return;
    }
    this.objects.delete(key);
  }

  list(options: { prefix: string; cursor?: string; limit?: number }) {
    this.listCalls += 1;
    const all = [...this.objects.entries()]
      .filter(([key]) => key.startsWith(options.prefix))
      .sort(([a], [b]) => (a < b ? -1 : 1));
    const start = options.cursor
      ? Math.max(
          all.findIndex(([key]) => key > options.cursor),
          0
        )
      : 0;
    const page = all.slice(
      start,
      options.limit ? start + options.limit : undefined
    );
    const truncated = options.limit
      ? start + options.limit < all.length
      : false;
    return {
      objects: page.map(([key, stored]) => ({
        key,
        size: stored.bytes?.length ?? 0,
        uploaded: new Date(stored.uploadedAt ?? 0),
      })),
      truncated,
      ...(truncated ? { cursor: page.at(-1)?.[0] } : {}),
    };
  }

  createMultipartUpload(
    key: string,
    options?: { httpMetadata?: Record<string, string> }
  ) {
    const uploadId = `upload-${this.multipartUploads.size + 1}`;
    this.multipartUploads.set(uploadId, {
      key,
      options,
      parts: new Map(),
    });
    return this.resumeMultipartUpload(key, uploadId);
  }

  resumeMultipartUpload(key: string, uploadId: string) {
    const upload = this.multipartUploads.get(uploadId);
    if (!upload || upload.key !== key) {
      throw new Error("multipart_not_found");
    }
    return {
      key,
      uploadId,
      uploadPart: (partNumber: number, value: Uint8Array | ReadableStream) =>
        Effect.runPromise(
          Effect.gen({ self: this }, function* () {
            if (this.failMultipartPartOnce.delete(partNumber)) {
              throw new Error(`multipart_part_${partNumber}_failed`);
            }
            const bytes =
              value instanceof Uint8Array
                ? value.slice()
                : new Uint8Array(
                    yield* Effect.promise(() =>
                      new Response(value).arrayBuffer()
                    )
                  );
            upload.parts.set(partNumber, bytes);
            return { partNumber, etag: `etag-${partNumber}` };
          })
        ),
      complete: (completed?: Array<{ partNumber: number }>) => {
        const parts = (
          completed ??
          [...upload.parts.keys()].map((partNumber) => ({ partNumber }))
        )
          .map(({ partNumber }) => upload.parts.get(partNumber))
          .filter((part): part is Uint8Array => Boolean(part));
        // R2 refuses to complete unless every part but the last is one size.
        const leading = parts.slice(0, -1);
        if (leading.some((part) => part.length !== leading[0]?.length)) {
          throw new Error(
            "completeMultipartUpload: All non-trailing parts must have the same size. (10048)"
          );
        }
        const total = parts.reduce((sum, part) => sum + part.length, 0);
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const part of parts) {
          bytes.set(part, offset);
          offset += part.length;
        }
        this.multipartCompletions.push({ key, bytes });
        this.objects.set(key, {
          bytes,
          httpMetadata: upload.options?.httpMetadata,
        });
        this.multipartUploads.delete(uploadId);
        return {
          key,
          size: bytes.length,
          get httpEtag() {
            return fakeHttpEtag(bytes);
          },
        };
      },
      abort: () => {
        this.multipartUploads.delete(uploadId);
        return Effect.runPromise(Effect.void);
      },
    };
  }

  storedBytes(key: string): Uint8Array | null {
    return this.objects.get(key)?.bytes ?? null;
  }
}

export function withObjectGates<T extends { BUCKET: unknown }>(
  env: T
): T & { OBJECT_GATES: ObjectGates } {
  const instances = new Map<string, ObjectDeletionGate>();
  const namespace = {
    idFromName: (key: string) => key,
    get(key: string) {
      let gate = instances.get(key);
      if (!gate) {
        const values = new Map<string, unknown>();
        const transactions = Semaphore.makeUnsafe(1);
        const storage = {
          get(name: string) {
            return Effect.runPromise(Effect.sync(() => values.get(name)));
          },
          put(name: string | Record<string, unknown>, value?: unknown) {
            if (typeof name === "string") {
              values.set(name, value);
            } else {
              for (const [entry, item] of Object.entries(name)) {
                values.set(entry, item);
              }
            }
            return Effect.runPromise(Effect.void);
          },
          delete(names: string | string[]) {
            for (const name of typeof names === "string" ? [names] : names) {
              values.delete(name);
            }
            return Effect.runPromise(Effect.void);
          },
          transaction<R>(
            callback: (store: typeof storage) => Promise<R>
          ): Promise<R> {
            return Effect.runPromise(
              transactions.withPermit(Effect.promise(() => callback(storage)))
            );
          },
        };
        gate = new ObjectDeletionGate(
          { storage } as unknown as DurableObjectState,
          { BUCKET: env.BUCKET as R2Bucket }
        );
        instances.set(key, gate);
      }
      const instance = gate;
      return {
        fetch: (input: RequestInfo, init?: RequestInit) =>
          instance.fetch(new Request(input, init)),
      };
    },
  };
  return {
    ...env,
    OBJECT_GATES: namespace as unknown as ObjectGates,
  };
}

export const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
export const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2,
]);
export const MP3_BYTES = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 1]);

export const mediaFacts = (overrides: Record<string, unknown> = {}) => ({
  audioCodec: null,
  durationSeconds: 2.5,
  format: "mp4",
  hasAudio: false,
  hasVideo: true,
  height: 36,
  videoCodec: "h264",
  width: 64,
  ...overrides,
});

export const rendererResponse = (
  fields: Record<string, unknown>,
  parts: Array<{ bytes: Uint8Array; name: string; type: string }> = []
): Response => {
  const body = new Uint8Array(
    parts.reduce((total, part) => total + part.bytes.length, 0)
  );
  let offset = 0;
  for (const part of parts) {
    body.set(part.bytes, offset);
    offset += part.bytes.length;
  }
  return new Response(body, {
    headers: {
      "x-teak-manifest": JSON.stringify({
        facts: null,
        parts: parts.map(({ bytes, name, type }) => ({
          length: bytes.length,
          name,
          type,
        })),
        protocol: 1,
        ...fields,
      }),
    },
  });
};

export const rendererError = (status: number, error: string): Response =>
  Response.json({ error, message: error }, { status });

export interface RendererCall {
  bytes: number;
  instance: string;
  path: string;
}

export const fakeRendererPool = (
  answer: (call: RendererCall) => Response | Promise<Response>
) => {
  const calls: RendererCall[] = [];
  const namespace = {
    get: (instance: string) => ({
      fetch: (request: Request) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const url = new URL(request.url);
            const call = {
              bytes: (yield* Effect.promise(() => request.arrayBuffer()))
                .byteLength,
              instance,
              path: `${url.pathname}${url.search}`,
            };
            calls.push(call);
            return yield* tryCall({
              try: () => answer(call),
              catch: (cause) => new Cause.UnknownError(cause),
            }).pipe(Effect.catch((error) => Effect.die(error.cause)));
          })
        ),
    }),
    idFromName: (name: string) => name,
  };
  return { calls, namespace: namespace as unknown as DurableObjectNamespace };
};
