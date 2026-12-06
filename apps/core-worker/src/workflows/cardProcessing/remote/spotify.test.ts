import { describe, expect, test } from "bun:test";
import { buildRawSelectorMap } from "@teak/convex/shared/linkCategory/enrichment";
import { richSiteJson } from "../../../test/richSites";
import { jsonResponse, socialFetch } from "../../../test/socialFetch";
import {
  fetchSpotifyDetails,
  fetchSpotifyTitle,
  parseSpotifyUrl,
} from "./spotify";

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
  test("a track: artist from its tag, cover from oEmbed", async () => {
    const fixture = richSiteJson("spotify-track.json");
    const { deps, requests } = socialFetch((url) =>
      url === oembedUrl(TRACK) ? jsonResponse(fixture) : undefined
    );

    const details = await fetchSpotifyDetails(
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
  });

  test("an album: artist from the description", async () => {
    const { deps } = socialFetch(() =>
      jsonResponse(richSiteJson("spotify-album.json"))
    );

    const details = await fetchSpotifyDetails(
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
  });

  test("a cover off Spotify's image hosts is dropped", async () => {
    const { deps } = socialFetch(() =>
      jsonResponse({ thumbnail_url: "https://tracker.example/pixel.png" })
    );

    const details = await fetchSpotifyDetails(TRACK, tags({}), deps);

    expect(details?.imageUrl).toBeUndefined();
  });
});

describe("fetchSpotifyTitle", () => {
  test("names an album whose page is only the web player", async () => {
    const { deps, requests } = socialFetch((url) =>
      url === oembedUrl(ALBUM)
        ? jsonResponse(richSiteJson("spotify-album.json"))
        : undefined
    );

    const title = await fetchSpotifyTitle(
      `${ALBUM}?si=share`,
      "Spotify – Web Player",
      deps
    );

    expect(requests).toEqual([oembedUrl(ALBUM)]);
    expect(title).toBe("Emotion (Deluxe)");
  });

  test.each([
    [ALBUM, "Emotion (Deluxe) - Album by Carly Rae Jepsen | Spotify"],
    [
      "https://example.com/album/1DFixLWuPkv3KT3TnV35m3",
      "Spotify – Web Player",
    ],
  ])("leaves %s alone", async (url, pageTitle) => {
    const { deps, requests } = socialFetch(() => jsonResponse({ title: "x" }));
    expect(await fetchSpotifyTitle(url, pageTitle, deps)).toBeUndefined();
    expect(requests).toEqual([]);
  });
});
