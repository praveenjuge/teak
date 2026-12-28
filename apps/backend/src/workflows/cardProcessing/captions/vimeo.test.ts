import { test } from "bun:test";
import { describe, expect, it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { jsonResponse, socialFetch } from "../../../test/socialFetch";
import { lookupVideoCaptions } from "./index";
import {
  chooseVimeoTrack,
  parseVimeoUrl,
  vimeoCaptions,
  vimeoTrackUrl,
} from "./vimeo";

const CONFIG = "https://player.vimeo.com/video/76979871/config";
const TRACK = "https://captions.vimeo.com/captions/140662.vtt?sig=x";
const VTT =
  "WEBVTT\n\n1\n00:00:05.237 --> 00:00:08.043\n<i>Here we make videos</i>\n<i>look good.</i>\n";

const config = (tracks: unknown[]) => ({ request: { text_tracks: tracks } });

const site = (answers: Record<string, () => Response>) =>
  socialFetch((url) => answers[url]?.());

describe("parseVimeoUrl", () => {
  test.each([
    ["https://vimeo.com/76979871", { id: "76979871" }],
    [
      "https://vimeo.com/76979871/1a2b3c4d5e",
      { hash: "1a2b3c4d5e", id: "76979871" },
    ],
    [
      "https://player.vimeo.com/video/76979871?h=abcdef12",
      { hash: "abcdef12", id: "76979871" },
    ],
    ["https://vimeo.com/showcase/11223344/video/76979871", { id: "76979871" }],
    [
      "https://vimeo.com/album/11223344/video/76979871/1a2b3c4d5e",
      { hash: "1a2b3c4d5e", id: "76979871" },
    ],
  ])("reads %s", (url, ref) => {
    expect(parseVimeoUrl(url)).toEqual(ref);
  });

  test.each([
    "https://vimeo.com/about",
    "https://vimeo.com/showcase/11223344",
    "https://vimeo.com/user12345/videos/76979871",
    "https://vimeo.com/../76979871x",
    "https://vimeo.com/%2E%2E%2F76979871",
    `https://vimeo.com/${"1".repeat(200)}`,
    "https://vimeo.com.example.com/76979871",
    "ftp://vimeo.com/76979871",
  ])("ignores %s", (url) => {
    expect(parseVimeoUrl(url)).toBeNull();
  });

  it("drops a hash that isn't hex", () => {
    expect(parseVimeoUrl("https://vimeo.com/76979871?h=../../x")).toEqual({
      id: "76979871",
    });
  });
});

describe("chooseVimeoTrack", () => {
  const track = (fields: Record<string, unknown>) => ({
    url: TRACK,
    ...fields,
  });

  it("English, then the uploader's default, then the first", () => {
    expect(
      chooseVimeoTrack([
        track({ default: true, lang: "de" }),
        track({ lang: "en" }),
        track({ lang: "fr" }),
      ])?.lang
    ).toBe("en");
    expect(
      chooseVimeoTrack([
        track({ lang: "ja" }),
        track({ default: true, lang: "fr" }),
      ])?.lang
    ).toBe("fr");
    expect(
      chooseVimeoTrack([track({ lang: "de" }), track({ lang: "ja" })])?.lang
    ).toBe("de");
  });

  it("captions (the spoken language) before subtitles, a person before automatic", () => {
    expect(
      chooseVimeoTrack([
        track({ kind: "subtitles", lang: "en" }),
        track({ kind: "captions", lang: "ja" }),
      ])?.lang
    ).toBe("ja");
    expect(
      chooseVimeoTrack([
        track({ kind: "captions", lang: "en", provenance: "ai_generated" }),
        track({ kind: "subtitles", lang: "es" }),
      ])?.lang
    ).toBe("es");
  });

  it("a track without a file is skipped", () => {
    expect(chooseVimeoTrack([{ lang: "en" }])).toBeUndefined();
  });
});

describe("vimeoTrackUrl", () => {
  test.each([
    [TRACK, TRACK],
    [
      "/texttrack/1.vtt?token=x",
      "https://player.vimeo.com/texttrack/1.vtt?token=x",
    ],
    ["http://captions.vimeo.com/x.vtt", null],
    ["https://attacker.example/x.vtt", null],
    ["https://vimeo.com.attacker.example/x.vtt", null],
    [undefined, null],
  ])("%s is %s", (raw, expected) => {
    expect(vimeoTrackUrl(raw)).toBe(expected);
  });
});

describe("fetchVimeoCaptions", () => {
  it.live("reads the chosen track as the transcript", () =>
    Effect.gen(function* () {
      const { deps, requests } = site({
        [CONFIG]: () =>
          jsonResponse(
            config([
              {
                kind: "subtitles",
                lang: "de",
                url: "https://captions.vimeo.com/de.vtt",
              },
              { kind: "subtitles", lang: "en", url: TRACK },
            ])
          ),
        [TRACK]: () => new Response(VTT),
      });

      expect(yield* vimeoCaptions({ id: "76979871" }, deps)).toEqual({
        captions: {
          auto: false,
          language: "en",
          text: "Here we make videos look good.",
        },
      });
      expect(requests).toEqual([CONFIG, TRACK]);
    })
  );

  test.each([
    [
      "a track off Vimeo",
      () =>
        jsonResponse(
          config([{ lang: "en", url: "https://attacker.example/x.vtt" }])
        ),
      "no_captions",
    ],
  ])("%s gives no transcript (%s)", (_name, respond, reason) =>
    runTest(
      Effect.gen(function* () {
        const { deps, requests } = site({ [CONFIG]: respond });

        expect<unknown>(yield* vimeoCaptions({ id: "76979871" }, deps)).toEqual(
          { reason }
        );
        expect(requests).toEqual([CONFIG]);
      })
    )
  );

  it.live("a redirect to a private address is refused", () =>
    Effect.gen(function* () {
      const { deps } = socialFetch(
        (url) =>
          url === CONFIG
            ? Response.redirect("https://internal.example/", 302)
            : undefined,
        { addresses: ["93.184.216.34"] }
      );
      const resolveDns = (hostname: string) =>
        Promise.resolve(
          hostname === "internal.example" ? ["10.0.0.5"] : ["93.184.216.34"]
        );

      expect(
        yield* vimeoCaptions({ id: "76979871" }, { ...deps, resolveDns })
      ).toEqual({ reason: "unreachable" });
    })
  );
});

describe("fetchVideoCaptions", () => {
  it.live("a YouTube or any other link asks nothing", () =>
    Effect.gen(function* () {
      const { deps, requests } = site({});

      expect(
        yield* lookupVideoCaptions(
          "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          deps
        )
      ).toBeNull();
      expect(
        yield* lookupVideoCaptions("https://example.com/talk", deps)
      ).toBeNull();
      expect(requests).toEqual([]);
    })
  );

  it.live("an unlisted video asks with its hash", () =>
    Effect.gen(function* () {
      const { deps, requests } = site({
        [`${CONFIG}?h=1a2b3c4d5e`]: () =>
          jsonResponse(config([{ lang: "en", url: TRACK }])),
        [TRACK]: () => new Response(VTT),
      });

      expect(
        (yield* lookupVideoCaptions(
          "https://vimeo.com/76979871/1a2b3c4d5e",
          deps
        ))?.text
      ).toBe("Here we make videos look good.");
      expect(requests[0]).toBe(`${CONFIG}?h=1a2b3c4d5e`);
    })
  );
});
