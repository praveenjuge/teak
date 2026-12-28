import type { Effect } from "effect";
export interface InboundAnswer {
  body: unknown;
  headers?: Record<string, string>;
  status: number;
}

export interface BackendInbound {
  attachment: (request: unknown) => Promise<InboundAnswer>;
  ingest: (payload: unknown) => Promise<InboundAnswer>;
}

export interface InboundEmailEnv {
  BACKEND_INBOUND?: BackendInbound;
  INBOUND_EMAIL_DOMAIN?: string;
  MAX_BODY_BYTES?: string;
}

export interface InboundMessage {
  readonly from: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array> | string | ArrayBuffer | Uint8Array;
  readonly rawSize: number;
  setReject: (reason: string) => void;
  readonly to: string;
}

/** One log line about a delivery: outcomes and counts, never content. */
export interface EmailLogEntry {
  readonly event: string;
  readonly [field: string]: unknown;
}

export interface Deps {
  log: (entry: EmailLogEntry) => Effect.Effect<void>;
  /**
   * Stores one attachment at the key the backend planned; fails with what
   * the bucket threw, `ObjectWriteBlockedError` for an account being deleted.
   */
  putObject: (
    key: string,
    body: Uint8Array,
    contentType: string
  ) => Effect.Effect<void, unknown>;
  sleep?: (ms: number) => Promise<void>;
}
