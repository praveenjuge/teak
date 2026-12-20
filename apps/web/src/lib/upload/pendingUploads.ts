import type { CardType } from "@teak/shared/constants";
import type { ClientCard } from "../cardTypes";

/**
 * Files on their way up, shown in the grid at once as cards of their own
 * (`isOptimisticCard`: a random UUID id) with a local preview and their
 * progress. A finished upload's card takes the placeholder's place; a
 * failed one stays, marked, with Retry and Remove, until the page reloads.
 * The upload queue (`GlobalFileDropProvider`) drives it; the library
 * screen and the cards read it.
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

type Listener = () => void;

/** How long a made card's placeholder may wait for the card to show. */
const SAVED_LINGER_MS = 10_000;

const entries = new Map<string, PendingUpload>();
const idOfFile = new WeakMap<File, string>();
const previews = new Map<string, string>();
const listeners = new Set<Listener>();
let shown: readonly PendingUpload[] = [];
let retry: ((file: File) => void) | undefined;

const changed = () => {
  // Newest first, like the library.
  shown = [...entries.values()].reverse();
  for (const listener of listeners) {
    listener();
  }
};

const cardTypeOf = (file: File): CardType => {
  const kind = file.type.split("/", 1)[0];
  if (kind === "image" || kind === "video" || kind === "audio") {
    return kind;
  }
  return "document";
};

const previewOf = (id: string, file: File): string | undefined => {
  if (
    !file.type.startsWith("image/") ||
    typeof URL.createObjectURL !== "function"
  ) {
    return;
  }
  const url = URL.createObjectURL(file);
  previews.set(id, url);
  return url;
};

const placeholderCard = (id: string, file: File, now: number): ClientCard => {
  const preview = previewOf(id, file);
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

const update = (
  file: File,
  change: (entry: PendingUpload) => PendingUpload
): void => {
  const id = idOfFile.get(file);
  const entry = id ? entries.get(id) : undefined;
  if (id && entry) {
    entries.set(id, change(entry));
    changed();
  }
};

const forget = (id: string) => {
  const entry = entries.get(id);
  if (!entry) {
    return;
  }
  entries.delete(id);
  idOfFile.delete(entry.file);
  const preview = previews.get(id);
  if (preview) {
    previews.delete(id);
    URL.revokeObjectURL(preview);
  }
  changed();
};

export const pendingUploads = {
  /** Shows a card for a file about to upload, or resets a retried one. */
  add(file: File, now = Date.now()): string {
    const known = idOfFile.get(file);
    if (known && entries.has(known)) {
      update(file, (entry) => ({ card: entry.card, file, progress: 0 }));
      return known;
    }
    const id = crypto.randomUUID();
    idOfFile.set(file, id);
    entries.set(id, {
      card: placeholderCard(id, file, now),
      file,
      progress: 0,
    });
    changed();
    return id;
  },
  progress(file: File, progress: number) {
    update(file, (entry) =>
      entry.progress === progress ? entry : { ...entry, progress }
    );
  },
  failed(file: File, reason: string) {
    update(file, (entry) => ({ ...entry, failed: reason }));
  },
  /**
   * The file's card is made. The library hides the placeholder once the
   * card shows there; it goes for good a little later either way.
   */
  saved(file: File, cardId: string) {
    const id = idOfFile.get(file);
    if (!id) {
      return;
    }
    update(file, (entry) => ({ ...entry, cardId, progress: 100 }));
    setTimeout(() => forget(id), SAVED_LINGER_MS);
  },
  remove: forget,
  /** Sends a failed file up again, through the queue that set `onRetry`. */
  retry(id: string) {
    const entry = entries.get(id);
    if (entry && retry) {
      retry(entry.file);
    }
  },
  onRetry(handler: (file: File) => void) {
    retry = handler;
    return () => {
      if (retry === handler) {
        retry = undefined;
      }
    };
  },
  entry: (id: string): PendingUpload | undefined => entries.get(id),
  idOf: (file: File): string | undefined => idOfFile.get(file),
  snapshot: (): readonly PendingUpload[] => shown,
  subscribe(listener: Listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

const NONE: readonly PendingUpload[] = [];

/** For `useSyncExternalStore` on the server: nothing is uploading there. */
export const noPendingUploads = (): readonly PendingUpload[] => NONE;
