import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { createDohResolver } from "./dns";
import { dohServer } from "../test/dohServer";
import { failureText } from "../test/effects";

const PUBLIC = "93.184.216.34";
const PUBLIC_V6 = "2606:2800:220:1:248:1893:25c8:1946";

describe("DNS over HTTPS", () => {
  it.live("returns every A and AAAA address, without the CNAME chain", () =>
    Effect.gen(function* () {
      const { fetcher, queries } = dohServer({
        "www.example.com": {
          A: [PUBLIC],
          AAAA: [PUBLIC_V6],
          cname: "example.edgekey.net.",
        },
      });
      expect(
        yield* Effect.promise(() =>
          createDohResolver(fetcher)("www.example.com")
        )
      ).toEqual([PUBLIC, PUBLIC_V6]);
      expect(queries.sort()).toEqual([
        "www.example.com A",
        "www.example.com AAAA",
      ]);
    })
  );

  it.live("a name that does not exist has no addresses", () =>
    Effect.gen(function* () {
      const { fetcher } = dohServer({});
      expect(
        yield* Effect.promise(() =>
          createDohResolver(fetcher)("nowhere.example")
        )
      ).toEqual([]);
    })
  );

  it.live("fails when the resolver cannot be reached", () =>
    Effect.gen(function* () {
      const down = (() =>
        Promise.resolve(new Response("down", { status: 502 }))) as typeof fetch;
      expect(
        yield* failureText(
          Effect.promise(() => createDohResolver(down)("example.com"))
        )
      ).toContain("doh_unavailable");
    })
  );
});
