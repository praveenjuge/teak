import { test } from "bun:test";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import PostalMime from "postal-mime";
import { fixture } from "../test/emailSupport";
import { parseAuthResults, type SenderRejection, verifySender } from "./auth";

const verdictFor = Effect.fnUntraced(function* (name: string) {
  return verifySender(
    yield* Effect.promise(() => PostalMime.parse(fixture(name)))
  );
});

describe("verifySender", () => {
  it.live(
    "a sender whose domain passed DMARC at Cloudflare is the From address",
    () =>
      Effect.gen(function* () {
        expect(yield* verdictFor("plain.eml")).toEqual({
          from: "ada.example@gmail.com",
          ok: true,
        });
      })
  );

  test.each<[string, SenderRejection]>([
    ["dmarc-fail.eml", "dmarc_fail"],
    ["from-mismatch.eml", "dmarc_domain_mismatch"],
    ["no-cloudflare.eml", "no_cloudflare_results"],
    ["two-from.eml", "multiple_from"],
  ])("%s is refused (%s)", (name, reason) =>
    Effect.runPromise(
      Effect.gen(function* () {
        expect(yield* verdictFor(name)).toEqual({ ok: false, reason });
      })
    )
  );

  test.each<[string, string, SenderRejection]>([
    ["no DMARC result at all", "", "dmarc_fail"],
    [
      "a DMARC pass that names no From domain",
      "\r\n dmarc=pass policy.dmarc=none;",
      "dmarc_domain_mismatch",
    ],
  ])("Cloudflare's header with %s is refused", (_name, dmarc, reason) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const eml = fixture("plain.eml").replace(
          "\r\n dmarc=pass header.from=gmail.com policy.dmarc=none;",
          dmarc
        );
        expect(eml).not.toContain("header.from=gmail.com");
        expect(
          verifySender(yield* Effect.promise(() => PostalMime.parse(eml)))
        ).toEqual({
          ok: false,
          reason,
        });
      })
    )
  );

  it.live(
    "a forged mx.cloudflare.net pass below Cloudflare's own fail still fails",
    () =>
      Effect.gen(function* () {
        expect(yield* verdictFor("forged-below.eml")).toEqual({
          ok: false,
          reason: "dmarc_fail",
        });
      })
  );

  it.live(
    "only the topmost authentication header counts, and it must be Cloudflare's",
    () =>
      Effect.gen(function* () {
        expect(yield* verdictFor("foreign-topmost.eml")).toEqual({
          ok: false,
          reason: "no_cloudflare_results",
        });
      })
  );

  it("a From header without an address is refused", () => {
    expect(
      verifySender({
        headers: [
          { key: "from", value: "Undisclosed recipients:;" },
          {
            key: "arc-authentication-results",
            value: "i=1; mx.cloudflare.net; dmarc=pass header.from=gmail.com",
          },
        ],
      })
    ).toEqual({ ok: false, reason: "no_from" });
  });
  it("case doesn't matter in the address or the verdict's domain", () => {
    expect(
      verifySender({
        headers: [
          {
            key: "authentication-results",
            value: "MX.Cloudflare.NET; DMARC=Pass header.from=Example.COM",
          },
          { key: "from", value: "Ada <Ada@Example.com>" },
        ],
      })
    ).toEqual({ from: "ada@example.com", ok: true });
  });

  it("a second DMARC result that fails refuses the message", () => {
    expect(
      verifySender({
        headers: [
          {
            key: "authentication-results",
            value:
              "mx.cloudflare.net; dmarc=pass header.from=gmail.com; dmarc=fail header.from=gmail.com",
          },
          { key: "from", value: "ada.example@gmail.com" },
        ],
      })
    ).toEqual({ ok: false, reason: "dmarc_fail" });
  });
});

describe("parseAuthResults", () => {
  it("reads Cloudflare's ARC results, comments and all", () => {
    const parsed = parseAuthResults(
      "i=1; mx.cloudflare.net; dkim=pass header.d=gmail.com; dmarc=pass header.from=gmail.com policy.dmarc=none; spf=pass (mx.cloudflare.net: domain of a@gmail.com designates 1.2.3.4 as permitted sender; really) smtp.mailfrom=a@gmail.com",
      true
    );
    expect(parsed.authservId).toBe("mx.cloudflare.net");
    expect(
      parsed.results.map((result) => [
        result.method,
        result.result,
        Object.fromEntries(result.properties),
      ])
    ).toEqual([
      ["dkim", "pass", { "header.d": "gmail.com" }],
      ["dmarc", "pass", { "header.from": "gmail.com", "policy.dmarc": "none" }],
      ["spf", "pass", { "smtp.mailfrom": "a@gmail.com" }],
    ]);
  });
});
