import type { AccountRouterService } from "@teak/files-protocol";

/** An inbound route's answer, as teak-api gives it: its status and JSON body. */
export interface InboundAnswer {
  body: unknown;
  headers?: Record<string, string>;
  status: number;
}

/** teak-api's `InboundEmail` entrypoint (apps/api-worker/src/index.ts). */
export interface TeakApiInbound {
  attachment: (request: unknown) => Promise<InboundAnswer>;
  ingest: (payload: unknown) => Promise<InboundAnswer>;
}

export interface InboundEmailEnv {
  EMAIL_INBOUND_SIGNING_SECRET?: string;
  /** `teak-api` sends Save by email there, with `TEAK_API_INBOUND` bound. */
  INBOUND_BACKEND?: string;
  INBOUND_EMAIL_DOMAIN?: string;
  MAX_BODY_BYTES?: string;
  /** teak-api's routing table, which picks the sender's backend. */
  TEAK_API_EDGE?: AccountRouterService;
  /** teak-api's `InboundEmail` entrypoint. */
  TEAK_API_INBOUND?: TeakApiInbound;
}

export interface EmailEnv extends InboundEmailEnv {
  CONVEX_SITE_URL?: string;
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
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Structured log line: outcomes and counts only, never content. */
  log: (entry: Record<string, unknown>) => void;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  timeout: (ms: number) => AbortSignal;
}
