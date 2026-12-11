import {
  getRawAttribute,
  type RawSelectorMap,
} from "@teak/shared/linkCategory/providers/common";
import { Effect, Schema } from "effect";
import {
  buildFacts,
  factValue,
  httpsUrlOn,
  looseField,
  orRemoteFallback,
  type RemoteDetails,
  type RemoteFetchDeps,
  remoteJsonAs,
} from "./common";

// Spotify's oEmbed has no artist field.

const SPOTIFY_PATH_REGEX =
  /^(?:\/intl-[a-z-]+)?\/(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]{10,40})\/?$/i;
const DESCRIPTION_SEPARATOR = " · ";

const TYPE_LABELS: Record<string, string> = {
  album: "Album",
  artist: "Artist",
  episode: "Episode",
  playlist: "Playlist",
  show: "Show",
  track: "Track",
};

const SpotifyOEmbed = Schema.Struct({
  thumbnail_url: looseField(Schema.String),
  title: looseField(Schema.String),
});

export interface SpotifyRef {
  id: string;
  kind: string;
  /** The page without its locale prefix or query, as oEmbed expects it. */
  url: string;
}

export const parseSpotifyUrl = (url: string): SpotifyRef | null => {
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== "https:" ||
      parsed.hostname.toLowerCase() !== "open.spotify.com"
    ) {
      return null;
    }
    const match = parsed.pathname.match(SPOTIFY_PATH_REGEX);
    if (!(match?.[1] && match[2])) {
      return null;
    }
    const kind = match[1].toLowerCase();
    return {
      id: match[2],
      kind,
      url: `https://open.spotify.com/${kind}/${match[2]}`,
    };
  } catch {
    return null;
  }
};

/**
 * The artist from `music:musician_description`, else the first part of a
 * track or album's description ("Artist · Album · Song · 1987").
 */
export const spotifyArtist = (
  kind: string,
  rawMap: RawSelectorMap
): string | undefined => {
  const musician = getRawAttribute(
    rawMap,
    "meta[name='music:musician_description']",
    "content"
  );
  if (musician) {
    return musician;
  }
  if (kind !== "track" && kind !== "album") {
    return;
  }
  const description =
    getRawAttribute(rawMap, "meta[property='og:description']", "content") ??
    getRawAttribute(rawMap, "meta[name='og:description']", "content");
  const parts = description?.split(DESCRIPTION_SEPARATOR) ?? [];
  const first = parts[0]?.trim();
  // "Album · 2015 · 15 songs" starts with the type, not a name.
  return parts.length >= 3 &&
    first &&
    first.toLowerCase() !== kind &&
    first.toLowerCase() !== "album"
    ? first
    : undefined;
};

const oEmbedUrl = (ref: SpotifyRef) =>
  `https://open.spotify.com/oembed?url=${encodeURIComponent(ref.url)}`;

// Spotify answers most fetchers with its web player shell, whose title is
// "Spotify – Web Player" whatever the link names.
const SHELL_TITLE_REGEX = /^spotify\b/i;

/**
 * The name of the album, track, playlist or show a Spotify link opens, from
 * oEmbed, when the page's own title is only the web player's. Undefined for
 * any other link, or when the page already named it.
 */
/** Spotify's oEmbed answer, or null when it failed (logged). */
const spotifyOEmbed = (ref: SpotifyRef, deps: RemoteFetchDeps) =>
  remoteJsonAs(SpotifyOEmbed, oEmbedUrl(ref), deps).pipe(
    Effect.map(({ data }) => data),
    orRemoteFallback(null)
  );

export const spotifyTitle = (
  sourceUrl: string,
  pageTitle: string | undefined,
  deps: RemoteFetchDeps
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const ref = parseSpotifyUrl(sourceUrl);
    if (!ref || (pageTitle && !SHELL_TITLE_REGEX.test(pageTitle.trim()))) {
      return;
    }
    const data = yield* spotifyOEmbed(ref, deps);
    return factValue(data?.title);
  });

export const fetchSpotifyTitle = (
  sourceUrl: string,
  pageTitle: string | undefined,
  deps: RemoteFetchDeps
): Promise<string | undefined> =>
  Effect.runPromise(spotifyTitle(sourceUrl, pageTitle, deps));

export const spotifyDetails = (
  sourceUrl: string,
  rawMap: RawSelectorMap,
  deps: RemoteFetchDeps
): Effect.Effect<RemoteDetails | null> =>
  Effect.gen(function* () {
    const ref = parseSpotifyUrl(sourceUrl);
    if (!ref) {
      return null;
    }
    const data = yield* spotifyOEmbed(ref, deps);
    const artist = factValue(spotifyArtist(ref.kind, rawMap));
    const details: RemoteDetails = {
      source: "spotify",
      facts: buildFacts([
        ["Artist", artist],
        ["Type", TYPE_LABELS[ref.kind]],
      ]),
    };
    const imageUrl =
      httpsUrlOn(data?.thumbnail_url, "spotifycdn.com") ??
      httpsUrlOn(data?.thumbnail_url, "scdn.co");
    if (imageUrl) {
      details.imageUrl = imageUrl;
    }
    return data || artist ? details : null;
  });

export const fetchSpotifyDetails = (
  sourceUrl: string,
  rawMap: RawSelectorMap,
  deps: RemoteFetchDeps
): Promise<RemoteDetails | null> =>
  Effect.runPromise(spotifyDetails(sourceUrl, rawMap, deps));
