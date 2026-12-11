import { type Option, Schema } from "effect";
import { MESSAGE_TYPES, type TeakRuntimeRequest } from "../types/messages";
import type { Platform } from "../types/social";
import { CardId, PatchCardPayloadSchema } from "./cardPatch";

/**
 * Every message the popup and content scripts may send the background, as
 * the background checks it. The content script itself stays plain
 * TypeScript: it only sends these.
 */
const bounded = (limit: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(limit));

const bare = <const T extends string>(type: T) =>
  Schema.Struct({ type: Schema.Literal(type) });

const TabId = Schema.Number.check(
  Schema.makeFilter((tabId) => Number.isSafeInteger(tabId) && tabId >= 0)
);

export const RuntimeRequest = Schema.Union([
  bare(MESSAGE_TYPES.GET_AUTH_STATE),
  bare(MESSAGE_TYPES.GET_INLINE_LABELS),
  bare(MESSAGE_TYPES.SIGN_IN),
  bare(MESSAGE_TYPES.SIGN_OUT),
  bare(MESSAGE_TYPES.RETRY_PENDING),
  bare(MESSAGE_TYPES.DISCARD_PENDING),
  Schema.Struct({
    type: Schema.Literal(MESSAGE_TYPES.SAVE_FILE),
    payload: Schema.Union([
      Schema.Struct({ id: bounded(128), file: Schema.instanceOf(File) }),
      // A file that isn't a File is refused, not dropped.
      Schema.Struct({
        id: bounded(128),
        file: Schema.optionalKey(Schema.Never),
      }),
    ]),
  }),
  Schema.Struct({
    type: Schema.Literal(MESSAGE_TYPES.SAVE_CONTENT),
    payload: Schema.Struct({
      content: bounded(512 * 1024),
      source: Schema.Literals(["popup-auto-save", "context-menu"]),
      tabId: Schema.optionalKey(TabId),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal(MESSAGE_TYPES.SAVE_ASSET),
    payload: Schema.Struct({ assetUrl: bounded(8192) }),
  }),
  Schema.Struct({
    type: Schema.Literal(MESSAGE_TYPES.SAVE_POST),
    payload: Schema.Struct({
      permalink: bounded(8192),
      // The background checks the platform against its own rules.
      platform: bounded(64) as unknown as Schema.Codec<Platform>,
      postKey: bounded(8192),
    }),
  }),
  Schema.Struct({
    type: Schema.Literal(MESSAGE_TYPES.PATCH_CARD),
    payload: PatchCardPayloadSchema,
  }),
  Schema.Struct({
    type: Schema.Literal(MESSAGE_TYPES.LOAD_SAVE_DETAILS),
    payload: Schema.Struct({ alreadySaved: Schema.Boolean, cardId: CardId }),
  }),
]);

/** The message as the background acts on it, or none for anything else. */
export const decodeRuntimeRequest = Schema.decodeUnknownOption(
  RuntimeRequest
) as (message: unknown) => Option.Option<TeakRuntimeRequest>;
