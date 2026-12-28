import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Result } from "effect";
import { richSiteFixture, xmlResponse } from "../../../test/richSites";
import { socialFetch } from "../../../test/socialFetch";
import { xmlElementsUnder } from "../xmlDocument";
import {
  arxivApiUrl,
  arxivDetails,
  arxivEntry,
  parseArxivAtomLoosely,
} from "./arxiv";

const answer = (id: string, fixture: string) =>
  socialFetch((url) =>
    url === arxivApiUrl(id) ? xmlResponse(richSiteFixture(fixture)) : undefined
  );

describe("fetchArxivDetails", () => {
  test("the API gets one encoded id", () => {
    expect(arxivApiUrl("hep-th/9901001")).toBe(
      "https://export.arxiv.org/api/query?id_list=hep-th%2F9901001"
    );
  });

  it.live("reads a new-style paper's facts, abstract and PDF", () =>
    Effect.gen(function* () {
      const { deps, requests } = answer("1706.03762", "arxiv-new.xml");

      const details = yield* arxivDetails(
        "https://arxiv.org/abs/1706.03762",
        deps
      );

      expect(requests).toEqual([arxivApiUrl("1706.03762")]);
      expect(details?.facts).toEqual([
        {
          label: "Authors",
          value: "Ashish Vaswani, Noam Shazeer, Niki Parmar et al.",
        },
        { label: "Published", value: "Jun 12, 2017" },
        { label: "Subject", value: "cs.CL" },
      ]);
      expect(details?.summary).toStartWith(
        "The dominant sequence transduction"
      );
      expect(details?.pdfUrl).toBe("https://arxiv.org/pdf/1706.03762");
    })
  );

  it.live("reads an old-style paper with its DOI, from its PDF URL", () =>
    Effect.gen(function* () {
      const { deps } = answer("hep-th/9901001v3", "arxiv-old.xml");

      const details = yield* arxivDetails(
        "https://arxiv.org/pdf/hep-th/9901001v3",
        deps
      );

      expect(details?.facts).toEqual([
        { label: "Authors", value: "Yosuke Imamura" },
        { label: "Published", value: "Jan 1, 1999" },
        { label: "Subject", value: "hep-th" },
        { label: "DOI", value: "10.1143/PTP.101.1155" },
      ]);
      expect(details?.pdfUrl).toBe("https://arxiv.org/pdf/hep-th/9901001");
    })
  );

  it.live("a withdrawn paper has no PDF to save", () =>
    Effect.gen(function* () {
      const { deps } = answer("0910.4008", "arxiv-withdrawn.xml");

      const details = yield* arxivDetails(
        "https://arxiv.org/abs/0910.4008",
        deps
      );

      expect(details?.facts?.[0]).toEqual({
        label: "Authors",
        value: "Matthew Daws",
      });
      expect(details?.pdfUrl).toBeUndefined();
    })
  );

  it.live("300 authors read as the first three et al.", () =>
    Effect.gen(function* () {
      const { deps } = answer("2101.00001", "arxiv-many-authors.xml");

      const details = yield* arxivDetails(
        "https://arxiv.org/abs/2101.00001",
        deps
      );

      expect(details?.facts?.[0]).toEqual({
        label: "Authors",
        value: "Author 1, Author 2, Author 3 et al.",
      });
    })
  );

  it.live("without an API slot nothing is requested", () =>
    Effect.gen(function* () {
      const { deps, requests } = answer("1706.03762", "arxiv-new.xml");

      const details = yield* arxivDetails("https://arxiv.org/abs/1706.03762", {
        ...deps,
        takeArxivSlot: Effect.succeed(false),
      });

      expect(details).toBeNull();
      expect(requests).toEqual([]);
    })
  );

  test("strict XML reads each answer the way the loose reader does", () => {
    for (const name of [
      "arxiv-new.xml",
      "arxiv-old.xml",
      "arxiv-withdrawn.xml",
      "arxiv-many-authors.xml",
    ]) {
      const xml = richSiteFixture(name);
      const strict = Effect.runSync(
        Effect.result(xmlElementsUnder(xml, (root) => [root, "entry"]))
      );
      expect(Result.isSuccess(strict)).toBe(true);
      expect(Effect.runSync(arxivEntry(xml))).toEqual(
        parseArxivAtomLoosely(xml)
      );
    }
  });

  test("an answer that isn't XML reads as no entry", () => {
    expect(Effect.runSync(arxivEntry("<feed><entry>"))).toEqual(
      parseArxivAtomLoosely("<feed><entry>")
    );
    expect(Effect.runSync(arxivEntry("Rate exceeded."))).toBeNull();
  });
});
