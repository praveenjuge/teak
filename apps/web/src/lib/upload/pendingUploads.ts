import type { CardType } from "@teak/shared/constants";
import { Clock, Effect, Option } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { isCardProcessing } from "@/components/cards/cardDisplay";
import type { ClientCard } from "../cardTypes";
import { videoStill } from "./videoStill";

/**
 * Files on their way up, shown in the grid at once as cards of their own
 * (`isOptimisticCard`) with a local preview and their progress. A finished
 * upload's card takes the placeholder's place; a failed one stays, with Retry
 * and Remove, until the page reloads.
 */

export interface PendingUpload {
  readonly card: ClientCard;
  /** The real card, once made; the placeholder goes when it shows. */
  readonly cardId?: string;
  /** Why it failed, once it has. */
  readonly failed?: string;
  readonly file: File;
  /** 0 to 100. */
  readonly progress: number;
}

/** How long a made card's placeholder may wait for the card to show. */
const SAVED_LINGER = "10 seconds";
/** A video's card gets its own still about ten seconds after it is made. */
const VIDEO_LINGER = "30 seconds";

/** The files on their way up, newest first, like the library. */
export const pendingUploadsAtom = Atom.make<readonly PendingUpload[]>([]).pipe(
  Atom.keepAlive
);

/** A card's upload, or null for a card that isn't a file on its way up. */
export const pendingUploadOf = Atom.family((id: string) =>
  Atom.make(
    (get) =>
      get(pendingUploadsAtom).find((entry) => entry.card.id === id) ?? null
  )
);

/**
 * Whether the placeholder still shows more than its made card: a picture's
 * card is made before the picture is stored, so the local preview stays up
 * until the card has one of its own.
 */
export const uploadShowsMore = (
  upload: PendingUpload,
  made: ClientCard
): boolean =>
  Boolean(upload.card.thumbnailUrl) &&
  !(made.thumbnailUrl ?? made.compactUrl ?? made.fileUrl) &&
  isCardProcessing(made);

/** The made card, over the local preview until its own picture has loaded. */
export const withLocalPreview = (
  made: ClientCard,
  { card }: PendingUpload
): ClientCard =>
  card.thumbnailUrl
    ? {
        ...made,
        fileHeight: made.fileHeight ?? card.fileHeight,
        fileWidth: made.fileWidth ?? card.fileWidth,
        localPreviewUrl: card.thumbnailUrl,
      }
    : made;

const cardTypeOf = (file: File): CardType => {
  const kind = file.type.split("/", 1)[0];
  if (kind === "image" || kind === "video" || kind === "audio") {
    return kind;
  }
  return "document";
};

const previewOf = (file: File): string | undefined =>
  file.type.startsWith("image/") && typeof URL.createObjectURL === "function"
    ? URL.createObjectURL(file)
    : undefined;

const placeholderCard = (id: string, file: File, now: number): ClientCard => {
  const preview = previewOf(file);
  const extension = file.name.includes(".")
    ? file.name.split(".").pop()?.toLowerCase()
    : undefined;
  return {
    aiTags: [],
    appUrl: "",
    content: "",
    createdAt: now,
    ...(extension ? { fileExtension: extension } : {}),
    fileName: file.name,
    fileSize: file.size,
    ...(preview ? { fileUrl: preview, thumbnailUrl: preview } : {}),
    id,
    isArchived: false,
    isDeleted: false,
    isFavorited: false,
    mimeType: file.type || "application/octet-stream",
    savedAt: now,
    tags: [],
    title: file.name,
    type: cardTypeOf(file),
    updatedAt: now,
  } as ClientCard;
};

const change = (
  file: File,
  next: (entry: PendingUpload) => PendingUpload
): Effect.Effect<void, never, AtomRegistry.AtomRegistry> =>
  Atom.update(pendingUploadsAtom, (entries) =>
    entries.map((entry) => (entry.file === file ? next(entry) : entry))
  );

/** Takes a card away, with its picture. */
export const forgetUpload = Effect.fnUntraced(function* (id: string) {
  const entry = yield* Atom.get(pendingUploadOf(id));
  if (!entry) {
    return;
  }
  yield* Atom.update(pendingUploadsAtom, (entries) =>
    entries.filter((other) => other !== entry)
  );
  // The card of a file is only ever drawn from its preview.
  if (entry.card.thumbnailUrl) {
    URL.revokeObjectURL(entry.card.thumbnailUrl);
  }
});

/** The size a picture is drawn at, for its tile to keep the right shape. */
const pictureSize = (url: string) =>
  Effect.callback<{ fileHeight: number; fileWidth: number }>((resume) => {
    const image = new Image();
    image.onload = () =>
      resume(
        Effect.succeed({
          fileHeight: image.naturalHeight,
          fileWidth: image.naturalWidth,
        })
      );
    image.src = url;
    return Effect.sync(() => {
      image.onload = null;
    });
  }).pipe(Effect.timeoutOption("10 seconds"));

/** Shows a card for a file about to upload, or resets a retried one. */
export const uploadStarts = Effect.fnUntraced(function* (file: File) {
  const entries = yield* Atom.get(pendingUploadsAtom);
  if (entries.some((entry) => entry.file === file)) {
    yield* change(file, ({ card }) => ({ card, file, progress: 0 }));
    return;
  }
  const now = yield* Clock.currentTimeMillis;
  const card = placeholderCard(crypto.randomUUID(), file, now);
  yield* Atom.set(pendingUploadsAtom, [
    { card, file, progress: 0 },
    ...entries,
  ]);
  if (card.type === "video") {
    yield* videoStill(file).pipe(
      Effect.flatMap(
        Effect.fnUntraced(function* ({ blob, ...size }) {
          const url = URL.createObjectURL(blob);
          yield* change(file, (entry) => ({
            ...entry,
            card: { ...entry.card, ...size, thumbnailUrl: url },
          }));
          // The card may have gone meanwhile.
          if (!(yield* Atom.get(pendingUploadOf(card.id)))) {
            URL.revokeObjectURL(url);
          }
        })
      ),
      Effect.ignore,
      Effect.forkDetach
    );
  } else if (card.fileUrl && typeof Image === "function") {
    yield* pictureSize(card.fileUrl).pipe(
      Effect.flatMap((size) =>
        Option.isSome(size) && size.value.fileWidth > 0
          ? change(file, (entry) => ({
              ...entry,
              card: { ...entry.card, ...size.value },
            }))
          : Effect.void
      ),
      Effect.forkDetach
    );
  }
});

export const uploadMoves = (file: File, progress: number) =>
  change(file, (entry) =>
    entry.progress === progress ? entry : { ...entry, progress }
  );

export const uploadFails = (file: File, failed: string) =>
  change(file, (entry) => ({ ...entry, failed }));

/**
 * The file's card is made. The library hides the placeholder once the card
 * shows there; it goes for good a little later either way.
 */
export const uploadLands = Effect.fnUntraced(function* (
  file: File,
  cardId: string
) {
  yield* change(file, (entry) => ({ ...entry, cardId, progress: 100 }));
  const entries = yield* Atom.get(pendingUploadsAtom);
  const landed = entries.find((entry) => entry.file === file);
  if (landed) {
    yield* forgetUpload(landed.card.id).pipe(
      Effect.delay(landed.card.type === "video" ? VIDEO_LINGER : SAVED_LINGER),
      Effect.forkDetach
    );
  }
});
