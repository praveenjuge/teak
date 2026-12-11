import { truncateCodePoints } from "@teak/shared/utils/codePoints";
import { Cause, Effect, Option } from "effect";
import { TeakApiError } from "teak-sdk";
import type { TeakEffectClient } from "teak-sdk/effect";
import type { TeakSaveResponse } from "../types/messages";
import { isSupportedInlineSaveHost } from "../types/social";
import { inExtensionWords, isSignedOut, teakEffectClient } from "./oauthAuth";
import { type PageSnapshot, uploadPageSnapshot } from "./pageSnapshot";
import { parseUrl } from "./restrictedUrl";

export type SaveSource =
  | "context-menu"
  | "context-menu-asset"
  | "inline-post"
  | "popup-auto-save"
  | "popup-file"
  | "shortcut";
export interface SaveToTeakInput {
  content: string;
  enforceAllowedHosts?: boolean;
  idempotencyKey?: string;
  /**
   * The snapshot an earlier attempt of this save uploaded, so a retry sends
   * the same body under its idempotency key.
   */
  pageSnapshotKey?: string;
  source: SaveSource;
  sourceTitle?: string;
  sourceUrl?: string;
}
export interface SaveToTeakDependencies {
  /** The Teak API to save through; the signed-in user's by default. */
  client?: TeakEffectClient;
  onPageSnapshotUploaded?: (pageSnapshotKey: string) => Effect.Effect<void>;
  pageSnapshot?: PageSnapshot | null;
}
const isHttpUrl = (value: string) =>
  value.startsWith("http://") || value.startsWith("https://");
const parseContentAsUrl = (content: string): URL | null => {
  // `new URL` encodes spaces and drops newlines, so text that only starts
  // with a link would otherwise save as a broken link.
  if (!isHttpUrl(content) || /\s/.test(content)) {
    return null;
  }

  return Option.getOrNull(
    Option.filter(
      parseUrl(content),
      (parsed) => parsed.protocol === "http:" || parsed.protocol === "https:"
    )
  );
};

const isAllowedInlineHost = (hostname: string): boolean =>
  isSupportedInlineSaveHost(hostname.toLowerCase());

const MAX_SOURCE_URL_LENGTH = 2048;
const MAX_SOURCE_TITLE_LENGTH = 300;

export const textSource = ({
  sourceTitle,
  sourceUrl,
}: Pick<SaveToTeakInput, "sourceTitle" | "sourceUrl">) => {
  const url = sourceUrl?.trim();
  if (!(url && parseContentAsUrl(url)) || url.length > MAX_SOURCE_URL_LENGTH) {
    return {};
  }
  const title = truncateCodePoints(
    sourceTitle?.trim() ?? "",
    MAX_SOURCE_TITLE_LENGTH
  ).trim();
  return title ? { sourceTitle: title, sourceUrl: url } : { sourceUrl: url };
};

/** A failed save as the popup and context menu show it. */
export const saveFailure = (
  error: unknown,
  fallback = "Failed to save content"
): TeakSaveResponse => {
  if (isSignedOut(error)) {
    return { status: "unauthenticated" };
  }
  const failure = inExtensionWords(error);
  let code: string | undefined;
  if (error instanceof TeakApiError) {
    code = error.code;
  } else if (error instanceof TypeError) {
    // The browser's own fetch failure: the popup words it as unreachable.
    code = "NETWORK_ERROR";
  }
  return {
    status: "error",
    ...(code ? { code } : {}),
    message: failure instanceof Error ? failure.message : fallback,
  };
};

/** A created card as a save result: a link already in Teak is a duplicate. */
export const savedResult = (created: {
  cardId: string;
  resaved?: true;
}): TeakSaveResponse =>
  created.resaved
    ? { status: "duplicate", cardId: created.cardId }
    : { status: "saved", cardId: created.cardId };

/** Saves a link or text as a card; a failure becomes the save's result. */
export const saveToTeak = (
  input: SaveToTeakInput,
  dependencies: SaveToTeakDependencies = {}
): Effect.Effect<TeakSaveResponse> =>
  Effect.gen(function* () {
    if (!input.content.trim()) {
      return {
        status: "error",
        message: "No content to save",
        code: "EMPTY_CONTENT",
      } satisfies TeakSaveResponse;
    }
    const parsedUrl = parseContentAsUrl(input.content.trim());
    if (
      input.enforceAllowedHosts &&
      !(parsedUrl && isAllowedInlineHost(parsedUrl.hostname))
    ) {
      return {
        status: "error",
        message: "Unsupported host for inline save",
        code: "UNSUPPORTED_HOST",
      } satisfies TeakSaveResponse;
    }
    const client = dependencies.client ?? teakEffectClient();
    const content = parsedUrl ? parsedUrl.toString() : input.content;
    let pageSnapshotKey = parsedUrl ? input.pageSnapshotKey : undefined;
    if (parsedUrl && !pageSnapshotKey && dependencies.pageSnapshot) {
      pageSnapshotKey =
        (yield* uploadPageSnapshot(dependencies.pageSnapshot, { client })) ??
        undefined;
      if (pageSnapshotKey && dependencies.onPageSnapshotUploaded) {
        yield* dependencies.onPageSnapshotUploaded(pageSnapshotKey);
      }
    }
    const idempotencyKey = input.idempotencyKey ?? crypto.randomUUID();
    return savedResult(
      yield* client.cards.create(
        parsedUrl
          ? { url: content, ...(pageSnapshotKey ? { pageSnapshotKey } : {}) }
          : { content, cardType: "text", ...textSource(input) },
        { idempotencyKey }
      )
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.succeed(saveFailure(Cause.squash(cause)))
    ),
    Effect.withSpan("saveToTeak")
  );
