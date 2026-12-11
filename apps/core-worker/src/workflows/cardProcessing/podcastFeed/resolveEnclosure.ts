import {
  getRawAttribute,
  type RawSelectorMap,
} from "@teak/shared/linkCategory/providers/common";
import { Cause, Effect, Option, Schema } from "effect";
import { errorMessage } from "../../../errors";
import { runObserved } from "../../../services/observability";
import {
  jsonLdNodes,
  looseField,
  orRemoteFallback,
  type RemoteFetchDeps,
  remoteText,
} from "../remote/common";
import { type FeedItem, feedItems } from "./feed";

// Where a podcast episode's audio file is, in order: the page's own
// `og:audio`, its JSON-LD `PodcastEpisode`, Apple's public iTunes lookup for
// an Apple Podcasts link, then the show's feed. Spotify episodes have no
// public audio. Lookups never throw: no audio found means no transcript.

export type EnclosureSource = "og_audio" | "json_ld" | "apple" | "feed";

export interface Enclosure {
  mimeType?: string;
  source: EnclosureSource;
  url: string;
}

export interface EnclosureLookupInput {
  entities: unknown[];
  rawMap: RawSelectorMap;
  sourceUrl: string;
  title?: string;
}

/** A show's feed or iTunes lookup of 200 episodes stays well under this. */
export const PODCAST_LOOKUP_MAX_BYTES = 2 * 1024 * 1024;
const APPLE_HOSTS = new Set(["podcasts.apple.com", "itunes.apple.com"]);
const APPLE_SHOW_PATH_REGEX = /\/podcast\/(?:[^/]+\/)?id(\d{1,15})\/?$/;
const APPLE_EPISODE_ID_REGEX = /^\d{1,20}$/;
const SPOTIFY_HOSTS = new Set(["open.spotify.com", "spotify.com"]);
const FEED_ACCEPT =
  "application/rss+xml, application/atom+xml, application/xml, text/xml";
const EPISODE_TYPES = ["PodcastEpisode"];
const AUDIO_MIME_TYPES = new Map([
  ["aac", "audio/aac"],
  ["m4a", "audio/mp4"],
  ["mp3", "audio/mpeg"],
  ["mp4", "audio/mp4"],
  ["ogg", "audio/ogg"],
  ["opus", "audio/ogg"],
  ["wav", "audio/wav"],
]);

const parseUrl = (value: string, base?: string): URL | null => {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
};

const httpUrl = (value: unknown, base?: string): string | undefined => {
  if (typeof value !== "string" || !value.trim()) {
    return;
  }
  const url = parseUrl(value.trim(), base);
  return url && (url.protocol === "https:" || url.protocol === "http:")
    ? url.href
    : undefined;
};

const hostOf = (url: string): string | undefined =>
  parseUrl(url)?.hostname.toLowerCase();

/** The page's own audio: `og:audio:secure_url`, then `og:audio`. */
export const findPageAudio = (rawMap: RawSelectorMap): Enclosure | null => {
  const url =
    httpUrl(
      getRawAttribute(rawMap, "meta[property='og:audio:secure_url']", "content")
    ) ??
    httpUrl(getRawAttribute(rawMap, "meta[property='og:audio']", "content"));
  if (!url) {
    return null;
  }
  const mimeType = getRawAttribute(
    rawMap,
    "meta[property='og:audio:type']",
    "content"
  );
  return { source: "og_audio", url, ...(mimeType ? { mimeType } : {}) };
};

const SCHEMA_PREFIX_REGEX = /^(?:schema:|https?:\/\/schema\.org\/)/i;

/** A node's types, with `schema:` and schema.org IRI prefixes dropped. */
const typesOf = (node: unknown): string[] =>
  [(node as Record<string, unknown> | null)?.["@type"]]
    .flat()
    .filter((type): type is string => typeof type === "string")
    .map((type) => type.replace(SCHEMA_PREFIX_REGEX, ""));

/** A `PodcastEpisode`'s `associatedMedia` or `audio` file, in or under `@graph`. */
export const findJsonLdAudio = (entities: unknown[]): Enclosure | null => {
  for (const node of jsonLdNodes(entities)) {
    if (!typesOf(node).some((type) => EPISODE_TYPES.includes(type))) {
      continue;
    }
    const episode = node as Record<string, unknown>;
    const media = [episode.associatedMedia, episode.audio].flat();
    for (const item of media) {
      const record = item as Record<string, unknown> | null;
      const url = httpUrl(typeof item === "string" ? item : record?.contentUrl);
      if (url) {
        const format = record?.encodingFormat;
        return {
          source: "json_ld",
          url,
          ...(typeof format === "string" && format.includes("/")
            ? { mimeType: format }
            : {}),
        };
      }
    }
  }
  return null;
};

export const parseApplePodcastUrl = (
  url: string
): { episodeId: string; showId: string } | null => {
  try {
    const parsed = new URL(url);
    if (!APPLE_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    const showId = parsed.pathname.match(APPLE_SHOW_PATH_REGEX)?.[1];
    const episodeId = parsed.searchParams.get("i");
    return showId && episodeId && APPLE_EPISODE_ID_REGEX.test(episodeId)
      ? { episodeId, showId }
      : null;
  } catch {
    return null;
  }
};

export const itunesLookupUrl = (showId: string) =>
  `https://itunes.apple.com/lookup?id=${showId}&entity=podcastEpisode&limit=200`;

const ItunesEpisode = Schema.Struct({
  episodeContentType: looseField(Schema.String),
  episodeFileExtension: looseField(Schema.String),
  episodeUrl: looseField(Schema.String),
  trackId: looseField(Schema.Union([Schema.Number, Schema.String])),
  wrapperType: looseField(Schema.String),
});

/** iTunes lookup results: the show, then its episodes. Other kinds are skipped. */
const ItunesLookup = Schema.Struct({
  results: Schema.Array(Schema.Unknown),
});

const decodeItunesLookup = Schema.decodeUnknownOption(ItunesLookup);
const decodeItunesEpisode = Schema.decodeUnknownOption(ItunesEpisode);

export const findItunesEpisode = (
  lookup: unknown,
  episodeId: string
): Enclosure | null => {
  const results = Option.getOrUndefined(decodeItunesLookup(lookup))?.results;
  if (!results) {
    return null;
  }
  const episode = results
    .flatMap((result) => Option.toArray(decodeItunesEpisode(result)))
    .find(
      (result) =>
        result.wrapperType === "podcastEpisode" &&
        String(result.trackId) === episodeId
    );
  const url = httpUrl(episode?.episodeUrl);
  if (!(episode && url)) {
    return null;
  }
  const extension = episode.episodeFileExtension?.toLowerCase() ?? "";
  const isVideo = episode.episodeContentType === "video";
  const mimeType =
    extension === "mp4" && isVideo
      ? "video/mp4"
      : AUDIO_MIME_TYPES.get(extension);
  return { source: "apple", url, ...(mimeType ? { mimeType } : {}) };
};

export const findFeedUrl = (
  rawMap: RawSelectorMap,
  sourceUrl: string
): string | undefined =>
  httpUrl(
    getRawAttribute(
      rawMap,
      "link[rel='alternate'][type='application/rss+xml']",
      "href"
    ),
    sourceUrl
  ) ??
  httpUrl(
    getRawAttribute(
      rawMap,
      "link[rel='alternate'][type='application/atom+xml']",
      "href"
    ),
    sourceUrl
  );

const comparableUrl = (url: string | undefined): string | undefined => {
  if (!url) {
    return;
  }
  const parsed = parseUrl(url.trim());
  if (!parsed) {
    return;
  }
  const path = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.hostname.toLowerCase()}${path}${parsed.search}`;
};

const comparableTitle = (title: string | undefined) =>
  title?.trim().replace(/\s+/g, " ").toLowerCase() || undefined;

/**
 * The feed item for this episode: the same link, then a guid equal to the
 * URL, then the same title. Only an item with an http(s) audio file counts.
 */
export const matchFeedItem = (
  items: FeedItem[],
  { sourceUrl, title }: { sourceUrl: string; title?: string }
): Enclosure | null => {
  const withAudio = items.filter((item) => httpUrl(item.enclosureUrl));
  const page = comparableUrl(sourceUrl);
  const wanted = comparableTitle(title);
  const item =
    (page && withAudio.find((entry) => comparableUrl(entry.link) === page)) ||
    (page && withAudio.find((entry) => comparableUrl(entry.guid) === page)) ||
    (wanted &&
      withAudio.find((entry) => comparableTitle(entry.title) === wanted));
  const url = httpUrl(item ? item.enclosureUrl : undefined);
  if (!(item && url)) {
    return null;
  }
  return {
    source: "feed",
    url,
    ...(item.enclosureType ? { mimeType: item.enclosureType } : {}),
  };
};

const lookUpApple = (
  sourceUrl: string,
  deps: RemoteFetchDeps
): Effect.Effect<Enclosure | null> =>
  Effect.gen(function* () {
    const ids = parseApplePodcastUrl(sourceUrl);
    if (!ids) {
      return null;
    }
    const { text } = yield* remoteText(itunesLookupUrl(ids.showId), deps, {
      accept: "application/json",
      maxBytes: PODCAST_LOOKUP_MAX_BYTES,
    });
    return yield* Effect.try(() =>
      findItunesEpisode(JSON.parse(text), ids.episodeId)
    ).pipe(Effect.orElseSucceed(() => null));
  }).pipe(orRemoteFallback(null));

const lookUpFeed = (
  input: EnclosureLookupInput,
  deps: RemoteFetchDeps
): Effect.Effect<Enclosure | null> =>
  Effect.gen(function* () {
    const feedUrl = findFeedUrl(input.rawMap, input.sourceUrl);
    if (!feedUrl) {
      return null;
    }
    const { text } = yield* remoteText(feedUrl, deps, {
      accept: FEED_ACCEPT,
      maxBytes: PODCAST_LOOKUP_MAX_BYTES,
    });
    return matchFeedItem(yield* feedItems(text), input);
  }).pipe(orRemoteFallback(null));

/** The first place that has the episode's audio, or null; never fails. */
export const enclosureFor = (
  input: EnclosureLookupInput,
  deps: RemoteFetchDeps
): Effect.Effect<Enclosure | null> =>
  Effect.gen(function* () {
    const host = hostOf(input.sourceUrl);
    if (!host || SPOTIFY_HOSTS.has(host)) {
      return null;
    }
    return (
      findPageAudio(input.rawMap) ??
      findJsonLdAudio(input.entities) ??
      (yield* lookUpApple(input.sourceUrl, deps)) ??
      (yield* lookUpFeed(input, deps))
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("[podcast] Audio lookup failed", {
        message: errorMessage(Cause.squash(cause)),
      }).pipe(Effect.as(null))
    )
  );

export const resolveEnclosure = (
  input: EnclosureLookupInput,
  deps: RemoteFetchDeps
): Promise<Enclosure | null> => runObserved(enclosureFor(input, deps));
