import type { DnsResolver } from "@teak/shared/files/ssrf";
import { Data, Effect, Result, Schema } from "effect";
import { HttpClient } from "effect/http";
import { discardBody, vendorHttpClient } from "./http/safeHttpClient";

// A Worker's own `fetch` cannot pin a connection to an address, so names are
// resolved over DNS-over-HTTPS and the link fetcher connects to the result.

const DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";
const DOH_TIMEOUT_MS = 5000;
const DNS_TYPES = { A: 1, AAAA: 28 } as const;
/** DoH `Status` values (DNS RCODEs). */
export const DNS_NOERROR = 0;
export const DNS_NXDOMAIN = 3;

export interface DnsAnswer {
  addresses: string[];
  /** The DoH response's `Status`. */
  status: number;
}

export type DnsLookup = (
  hostname: string,
  type: keyof typeof DNS_TYPES,
  signal: AbortSignal
) => Promise<DnsAnswer>;

/** A DoH query that got no usable answer. */
export class DohFailed extends Data.TaggedError("DohFailed")<{
  readonly reason: string;
}> {
  override get message() {
    return this.reason;
  }
}

/** The part of a DoH JSON answer Teak reads. */
const DohAnswer = Schema.Struct({
  Status: Schema.Number,
  Answer: Schema.optional(
    Schema.Array(
      Schema.Struct({
        data: Schema.optional(Schema.Unknown),
        type: Schema.optional(Schema.Unknown),
      })
    ).pipe(Schema.catchDecoding(() => Effect.succeedNone))
  ),
});

/** One DoH query; keeps NXDOMAIN apart from a lookup that failed. */
export const dohQuery = Effect.fn("Dns.query")(function* (
  hostname: string,
  type: keyof typeof DNS_TYPES
) {
  const client = yield* HttpClient.HttpClient;
  const url = new URL(DOH_ENDPOINT);
  url.searchParams.set("name", hostname);
  url.searchParams.set("type", type);
  const response = yield* client
    .get(url.toString(), { headers: { accept: "application/dns-json" } })
    .pipe(Effect.mapError(() => new DohFailed({ reason: "doh_unreachable" })));
  if (response.status < 200 || response.status >= 300) {
    yield* discardBody(response);
    return yield* new DohFailed({ reason: `doh_status_${response.status}` });
  }
  const body = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(DohAnswer)),
    Effect.mapError(() => new DohFailed({ reason: "doh_bad_answer" }))
  );
  // The answer also lists the CNAME chain; only address records count.
  const addresses =
    body.Status === DNS_NOERROR && body.Answer
      ? body.Answer.flatMap((answer) =>
          answer.type === DNS_TYPES[type] && typeof answer.data === "string"
            ? [answer.data]
            : []
        )
      : [];
  return { addresses, status: body.Status } satisfies DnsAnswer;
});

/** One DoH query as a Promise, over `fetcher` (global `fetch` by default). */
export const createDohLookup =
  (fetcher?: typeof fetch): DnsLookup =>
  (hostname, type, signal) =>
    Effect.runPromise(
      dohQuery(hostname, type).pipe(Effect.provide(vendorHttpClient(fetcher))),
      { signal }
    );

/** Every A and AAAA address of a name; fails only when neither query answered. */
export const dohAddresses = (hostname: string) =>
  Effect.forEach(
    ["A", "AAAA"] as const,
    (type) =>
      dohQuery(hostname, type).pipe(
        Effect.timeout(DOH_TIMEOUT_MS),
        Effect.result
      ),
    { concurrency: "unbounded" }
  ).pipe(
    Effect.flatMap((results) =>
      results.every(Result.isFailure)
        ? Effect.fail(new DohFailed({ reason: "doh_unavailable" }))
        : Effect.succeed(
            results.flatMap((result) =>
              Result.isSuccess(result) ? result.success.addresses : []
            )
          )
    ),
    Effect.withSpan("Dns.addresses")
  );

/**
 * Every A and AAAA address of a name, for `safeFetch`. A name that doesn't
 * exist has none; it throws only when neither query could be answered.
 */
export const createDohResolver =
  (fetcher?: typeof fetch): DnsResolver =>
  (hostname) =>
    Effect.runPromise(
      dohAddresses(hostname).pipe(Effect.provide(vendorHttpClient(fetcher)))
    );
