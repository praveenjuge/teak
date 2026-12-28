import { describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { buildRawSelectorMap } from "../../../linkCategory/enrichment";
import { richSiteJson } from "../../../test/richSites";
import { jsonResponse, socialFetch } from "../../../test/socialFetch";
import { parseSpotifyUrl, spotifyDetails, spotifyTitle } from "./spotify";

const oembedUrl = (page: string) =>
  `https://open.spotify.com/oembed?url=${encodeURIComponent(page)}`;

const tags = (entries: Record<string, string>) =>
  buildRawSelectorMap(
    Object.entries(entries).map(([selector, content]) => ({
      selector,
      results: [{ attributes: [{ name: "content", value: content }] }],
    }))
  );

const TRACK = "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC";
const ALBUM = "https://open.spotify.com/album/1DFixLWuPkv3KT3TnV35m3";

describe("parseSpotifyUrl", () => {
  test.each([
    [TRACK, "track", TRACK],
    [`${ALBUM}?si=abc`, "album", ALBUM],
    [
      "https://open.spotify.com/intl-de/track/4uLU6hMCjMI75M1A2tKUQC",
      "track",
      TRACK,
    ],
  ])("reads %s", (url: string, kind: string, page: string) => {
    expect(parseSpotifyUrl(url)).toMatchObject({ kind, url: page });
  });

  test.each([
    "https://open.spotify.com/search/rick",
    "https://open.spotify.com/track/short",
    "https://spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
    "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC/../../oembed",
  ])("ignores %s", (url: string) => {
    expect(parseSpotifyUrl(url)).toBeNull();
  });
});

describe("fetchSpotifyDetails", () => {
  it.live("a track: artist from its tag, cover from oEmbed", () =>
    Effect.gen(function* () {
      const fixture = richSiteJson("spotify-track.json");
      const { deps, requests } = socialFetch((url) =>
        url === oembedUrl(TRACK) ? jsonResponse(fixture) : undefined
      );

      const details = yield* spotifyDetails(
        `${TRACK}?si=share`,
        tags({ "meta[name='music:musician_description']": "Rick Astley" }),
        deps
      );

      expect(requests).toEqual([oembedUrl(TRACK)]);
      expect(details).toEqual({
        source: "spotify",
        facts: [
          { label: "Artist", value: "Rick Astley" },
          { label: "Type", value: "Track" },
        ],
        imageUrl: fixture.thumbnail_url,
      });
    })
  );

  it.live("an album: artist from the description", () =>
    Effect.gen(function* () {
      const { deps } = socialFetch(() =>
        jsonResponse(richSiteJson("spotify-album.json"))
      );

      const details = yield* spotifyDetails(
        ALBUM,
        tags({
          "meta[property='og:description']":
            "Carly Rae Jepsen · album · 2015 · 15 songs",
        }),
        deps
      );

      expect(details?.facts).toEqual([
        { label: "Artist", value: "Carly Rae Jepsen" },
        { label: "Type", value: "Album" },
      ]);
    })
  );

  it.live("a cover off Spotify's image hosts is dropped", () =>
    Effect.gen(function* () {
      const { deps } = socialFetch(() =>
        jsonResponse({ thumbnail_url: "https://tracker.example/pixel.png" })
      );

      const details = yield* spotifyDetails(TRACK, tags({}), deps);

      expect(details?.imageUrl).toBeUndefined();
    })
  );
});

describe("fetchSpotifyTitle", () => {
  it.live("names an album whose page is only the web player", () =>
    Effect.gen(function* () {
      const { deps, requests } = socialFetch((url) =>
        url === oembedUrl(ALBUM)
          ? jsonResponse(richSiteJson("spotify-album.json"))
          : undefined
      );

      const title = yield* spotifyTitle(
        `${ALBUM}?si=share`,
        "Spotify – Web Player",
        deps
      );

      expect(requests).toEqual([oembedUrl(ALBUM)]);
      expect(title).toBe("Emotion (Deluxe)");
    })
  );

  test.each([
    [ALBUM, "Emotion (Deluxe) - Album by Carly Rae Jepsen | Spotify"],
    [
      "https://example.com/album/1DFixLWuPkv3KT3TnV35m3",
      "Spotify – Web Player",
    ],
  ])("leaves %s alone", (url, pageTitle) =>
    runTest(
      Effect.gen(function* () {
        const { deps, requests } = socialFetch(() =>
          jsonResponse({ title: "x" })
        );
        expect(yield* spotifyTitle(url, pageTitle, deps)).toBeUndefined();
        expect(requests).toEqual([]);
      })
    )
  );
});
