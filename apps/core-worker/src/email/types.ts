import type { Effect } from "effect";
/** An inbound route's answer, as the backend gives it: its status and JSON body. */
export interface InboundAnswer {
  body: unknown;
  headers?: Record<string, string>;
  status: number;
}

/** The backend's Save by email (`backendInbound`, src/backend/index.ts). */
export interface BackendInbound {
  attachment: (request: unknown) => Promise<InboundAnswer>;
  ingest: (payload: unknown) => Promise<InboundAnswer>;
}

export interface InboundEmailEnv {
  /** The backend's Save by email. */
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

export interface Deps {
  /** Structured log line: outcomes and counts only, never content. */
  log: (entry: Record<string, unknown>) => void;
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
