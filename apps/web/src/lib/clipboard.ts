import type { TeakTranslator } from "@teak/i18n";
import { Data, Effect } from "effect";
import { toast } from "@/components/ui/toast";

export type ClipboardTranslator = TeakTranslator<"lib.clipboard">;

export interface CopyTextMessages {
  copied: string;
  failed: string;
}

/** The browser refused a clipboard write (no focus, no permission). */
export class ClipboardRefused extends Data.TaggedError("ClipboardRefused")<{
  readonly cause: unknown;
}> {}

/** Writes `text` to the clipboard. */
export const writeClipboardText = (
  text: string
): Effect.Effect<void, ClipboardRefused> =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(text),
    catch: (cause) => new ClipboardRefused({ cause }),
  });

/**
 * Copies text and says so in a toast, or that it couldn't; answers whether
 * it copied. `text` may still be on its way, so a caller can start the copy
 * within the click.
 */
export const copyText = <E>(
  text: string | Effect.Effect<string, E>,
  { copied, failed }: CopyTextMessages,
  toastId?: string
): Effect.Effect<boolean> => {
  const show = (notify: typeof toast.success, message: string) =>
    toastId === undefined ? notify(message) : notify(message, { id: toastId });
  return (typeof text === "string" ? Effect.succeed(text) : text).pipe(
    Effect.flatMap(writeClipboardText),
    Effect.match({
      onFailure: (error) => {
        console.error("Failed to copy", error);
        show(toast.error, failed);
        return false;
      },
      onSuccess: () => {
        show(toast.success, copied);
        return true;
      },
    })
  );
};

export const copyColorHexToClipboard = (
  hex: string,
  t: ClipboardTranslator
): Effect.Effect<boolean> =>
  copyText(hex, {
    copied: t("copiedColor", { hex }),
    failed: t("copyFailed"),
  });
