import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { tryCall } from "../boundary/call";
import type {
  BackendInbound,
  Deps,
  InboundAnswer,
  InboundEmailEnv,
  InboundMessage,
} from "../email/types";

export const fixture = (name: string): string =>
  readFileSync(new URL(`../email/fixtures/${name}`, import.meta.url), "utf8");

export const headersOf = (eml: string): Headers => {
  const block = eml.split(/\r?\n\r?\n/, 1)[0] ?? "";
  const headers = new Headers();
  for (const line of block.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers.append(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
  }
  return headers;
};

export const messageOf = (
  eml: string,
  envelope: { from?: string; to?: string } = {}
) => {
  const rejections: string[] = [];
  const message: InboundMessage = {
    from: envelope.from ?? "ada.example@gmail.com",
    headers: headersOf(eml),
    raw: eml,
    rawSize: new TextEncoder().encode(eml).byteLength,
    setReject: (reason) => {
      rejections.push(reason);
    },
    to: envelope.to ?? "save@in.teakvault.com",
  };
  return { message, rejections };
};

/** The backend's `InboundEmail` entrypoint, answering what each call is given. */
export const fakeBackend = (
  answers: {
    attachment?: (request: unknown) => InboundAnswer;
    ingest?: (payload: unknown) => InboundAnswer;
  } = {}
) => {
  const ingested: unknown[] = [];
  const finalized: unknown[] = [];
  const inbound: BackendInbound = {
    ingest: (payload) =>
      Effect.runPromise(
        Effect.sync(() => {
          ingested.push(payload);
          return (
            answers.ingest?.(payload) ?? {
              status: 200,
              body: { receiptKey: null, status: "saved", uploads: [] },
            }
          );
        })
      ),
    attachment: (request) =>
      Effect.runPromise(
        Effect.sync(() => {
          finalized.push(request);
          return (
            answers.attachment?.(request) ?? {
              status: 200,
              body: { cardId: "card", status: "saved" },
            }
          );
        })
      ),
  };
  return { finalized, inbound, ingested };
};

export const testEnv = (
  inbound: BackendInbound = fakeBackend().inbound
): InboundEmailEnv => ({
  INBOUND_EMAIL_DOMAIN: "in.teakvault.com",
  MAX_BODY_BYTES: "1048576",
  BACKEND_INBOUND: inbound,
});

export interface RecordedPut {
  body: Uint8Array;
  contentType: string;
  key: string;
}

/**
 * Deps whose bucket records each attachment and runs `store` for it, which
 * may throw to refuse or fail the write.
 */
export const fakeDeps = (
  store: (put: RecordedPut, nth: number) => void | Promise<void> = () =>
    undefined
) => {
  const puts: RecordedPut[] = [];
  const sleeps: number[] = [];
  const logs: Record<string, unknown>[] = [];
  const deps: Deps = {
    putObject: (key, body, contentType) =>
      tryCall({
        try: () => {
          const put = { body, contentType, key };
          puts.push(put);
          return store(put, puts.length - 1);
        },
        catch: (error): unknown => error,
      }),
    log: (entry) => {
      logs.push(entry);
    },
    sleep: (ms) =>
      Effect.runPromise(
        Effect.sync(() => {
          sleeps.push(ms);
        })
      ),
  };
  return { deps, logs, puts, sleeps };
};

export const json = (status: number, body: unknown): Response =>
  Response.json(body, { status });
