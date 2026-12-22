import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import {
  LINK_PASTE_ACTIVE_CODE,
  LINK_PASTE_LIMIT,
  LINK_PASTE_MAX_INPUT,
} from "@teak/shared/constants";
import { Effect } from "effect";
import { useMemo, useRef, useState } from "react";
import { Maximize2 } from "vadivam";
import { useGlobalFileDrop } from "@/components/providers/GlobalFileDropProvider";
import {
  MarkdownTextEditor,
  preloadMarkdownTextEditor,
} from "@/components/text-editor";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { IconSvg } from "@/components/ui/IconSvg";
import { toast } from "@/components/ui/toast";
import { useUpgradeAction } from "@/hooks/useUpgradeAction";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
import { NEW_NOTE_COMPOSER_ATTRIBUTE } from "@/lib/keyboardShortcuts";
import { loadedMarkdownTools, markdownTools } from "@/lib/markdownLater";
import { fire, useScoped, whenIdle } from "@/lib/scoped";
import { cn } from "@/lib/utils";
import { isRefusedWith } from "@/lib/v1Errors";
import { useCanCreateCard } from "../../hooks/useCanCreateCard";
import { useCardLinkEditor } from "../../hooks/useCardLinkEditor";
import { useWarnBeforeUnload } from "../../hooks/useWarnBeforeUnload";
import {
  ariaKeyShortcut,
  FOCUS_NOTE_KEYS,
  SAVE_NOTE_KEYS,
} from "../../lib/keyboardShortcuts";
import { FocusEditor } from "../lazyDialogs";
import {
  PRIMARY_BUTTON_KEYS_CLASS,
  ShortcutKeys,
  ShortcutTooltip,
} from "../shortcuts/ShortcutTooltip";
import { useFocusMode } from "../text-editor/useFocusMode";
import { useComposer } from "./ComposerProvider";
import { useSaveNote } from "./useSaveNote";

const isPasteActiveError = (err: unknown): boolean =>
  isRefusedWith(err, LINK_PASTE_ACTIVE_CODE);

export interface AddCardFormProps {
  autoFocus?: boolean;
  onOpenCard?: (cardId: string) => void;
  onSuccess?: () => void;
}

export function AddCardForm({
  onSuccess,
  autoFocus = false,
  onOpenCard,
}: AddCardFormProps) {
  const t = useTranslations("forms.addCard");
  const tPaste = useTranslations("forms.pasteLinks");
  const tEditor = useTranslations("textEditor");
  const tc = useTranslations("common");
  const {
    addPasteJob,
    content,
    draftStored,
    focusHandled,
    focusPending,
    latestContent,
    pasteInProgress,
    pasteReachedLimit,
    setContent,
  } = useComposer();
  const {
    close: closeFocus,
    inlineEditorValue,
    isFocusOpen,
    open: openFocus,
  } = useFocusMode(content);

  const globalFileDrop = useGlobalFileDrop();
  const accountCanCreateCard = useCanCreateCard();
  const canCreateCard = accountCanCreateCard ?? true;
  const basePlaceholderText = canCreateCard
    ? t("placeholder")
    : t("upgradePlaceholder");
  const inlinePlaceholderText = basePlaceholderText;
  const focusPlaceholderText = basePlaceholderText;
  const hasContent = Boolean(content.trim());
  // Read, not subscribed to: the tools' arrival mustn't re-render the
  // composer while its editor loads (`useMarkdownTools`). The next
  // keystroke picks them up.
  const markdown = loadedMarkdownTools();
  const linkList = useMemo(
    () => markdown?.extractLinkList(content) ?? null,
    [content, markdown]
  );
  let saveLabel = tc("save");
  if (linkList && linkList.length > LINK_PASTE_LIMIT) {
    saveLabel = t("saveFirstLinks", { count: LINK_PASTE_LIMIT });
  } else if (linkList) {
    saveLabel = t("saveLinks", { count: linkList.length });
  }
  const cardLinks = useCardLinkEditor({ onOpenCard, value: content });
  const hasShownBlockedToastRef = useRef<boolean>(false);

  const { showUpgradeToast } = useUpgradeAction();

  // The editor's code loads on the first click into "Write a note…". Load
  // it, and the focus editor, while the app is idle instead, so a note can
  // still be written after the connection drops.
  useScoped(
    () =>
      whenIdle(
        Effect.all(
          [
            Effect.tryPromise(() => preloadMarkdownTextEditor()),
            Effect.tryPromise(() => FocusEditor.preload()),
          ],
          { concurrency: "unbounded" }
        )
      ),
    []
  );

  useScoped(
    () =>
      Effect.sync(() => {
        if (accountCanCreateCard === false) {
          if (!(hasShownBlockedToastRef.current || pasteInProgress)) {
            if (!pasteReachedLimit) {
              showUpgradeToast(undefined, { placement: "composer_toast" });
            }
            hasShownBlockedToastRef.current = true;
          }
          return;
        }

        hasShownBlockedToastRef.current = false;
      }),
    [accountCanCreateCard, pasteInProgress, pasteReachedLimit, showUpgradeToast]
  );

  const { saveNote } = useSaveNote({ onOpenCard, onSuccess });
  const startLinkPaste = useMutation(v1Mutation("startLinkPaste")).run;

  const resetDraft = () => {
    setContent("");
  };

  const restoreDraft = (submittedContent: string) => {
    const newerDraft = latestContent();
    setContent(
      newerDraft.trim()
        ? `${submittedContent}\n\n${newerDraft}`
        : submittedContent
    );
  };

  const [savingNotes, setSavingNotes] = useState(0);
  useWarnBeforeUnload(savingNotes > 0 || (hasContent && !draftStored));

  const whileSaving = <A,>(save: Effect.Effect<A>) =>
    Effect.sync(() => setSavingNotes((count) => count + 1)).pipe(
      Effect.andThen(save),
      Effect.ensuring(Effect.sync(() => setSavingNotes((count) => count - 1)))
    );

  const submitLinkList = (
    submittedContent: string,
    links: string[]
  ): Effect.Effect<boolean> =>
    Effect.suspend(() => {
      resetDraft();
      const urls = links.slice(0, LINK_PASTE_MAX_INPUT);
      const toastId = toast.loading(
        tPaste("progress", {
          done: 0,
          total: Math.min(links.length, LINK_PASTE_LIMIT),
        })
      );
      captureEvent("card_create_submitted", {
        card_type: "link",
        source: "web",
        via: "link_paste",
      });
      return whileSaving(
        startLinkPaste({ body: { urls } }).pipe(
          Effect.match({
            onFailure: (error) => {
              console.error("Failed to start saving links:", error);
              restoreDraft(submittedContent);
              toast.error(
                isPasteActiveError(error) ? tPaste("active") : tPaste("failed"),
                { id: toastId }
              );
              return false;
            },
            onSuccess: ({ id }) => {
              onSuccess?.();
              addPasteJob({
                extraOmitted: links.length - urls.length,
                jobId: id,
                toastId,
              });
              return true;
            },
          })
        )
      );
    });

  // The draft is read once the Markdown tools are here, and cleared in the
  // same turn, so saving again while they load finds nothing left to save.
  const submitTextCard = (): Effect.Effect<boolean> =>
    Effect.flatMap(markdownTools, (tools) => {
      const submittedContent = latestContent();
      if (!submittedContent.trim()) {
        return Effect.succeed(false);
      }
      const links = tools.extractLinkList(submittedContent);
      if (links) {
        return submitLinkList(submittedContent, links);
      }
      if (!canCreateCard) {
        showUpgradeToast();
        return Effect.succeed(false);
      }
      resetDraft();
      return whileSaving(
        saveNote(submittedContent, {
          onNotSaved: () => restoreDraft(submittedContent),
          onRestored: () => {
            if (latestContent().trim() === submittedContent.trim()) {
              resetDraft();
            }
          },
        })
      );
    });

  const handleTextSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fire(submitTextCard());
  };

  const handleFocusSave = () => {
    closeFocus();
    fire(submitTextCard());
  };

  return (
    <>
      <FocusEditor
        canSave={Boolean(content.trim())}
        cardLinks={cardLinks}
        onChange={setContent}
        onRequestClose={closeFocus}
        onSave={handleFocusSave}
        open={isFocusOpen}
        placeholder={focusPlaceholderText}
        saveLabel={saveLabel}
        title={t("focus")}
        value={content}
      />
      <Card
        className="group/composer focus-within:border-ring focus-within:ring-ring/50 relative min-h-36 w-full overflow-hidden p-0 shadow-none focus-within:ring-[3px]"
        {...{ [NEW_NOTE_COMPOSER_ATTRIBUTE]: "" }}
        onFocus={focusHandled}
      >
        {!hasContent && (
          <ShortcutKeys
            className="pointer-events-none absolute top-3 right-3 group-focus-within/composer:hidden max-sm:hidden pointer-coarse:hidden"
            keys={["N"]}
          />
        )}
        <CardContent className="h-full p-0">
          <form
            className="relative flex min-h-36 flex-1 flex-col"
            data-card-creation-status={
              accountCanCreateCard === undefined ? "loading" : "ready"
            }
            onSubmit={handleTextSubmit}
          >
            <MarkdownTextEditor
              ariaLabel={tEditor("note.contentLabel")}
              autoFocus={autoFocus || focusPending}
              blurOnEscape
              cardLinks={cardLinks}
              className={cn(
                "h-full min-h-20 flex-1 p-2",
                hasContent && "pb-12"
              )}
              minHeight="5rem"
              onChange={setContent}
              onLimitExceeded={() => toast.error(tEditor("note.tooLarge"))}
              onOpenFullScreen={openFocus}
              onPasteFiles={globalFileDrop?.enqueueFiles}
              onSaveShortcut={() => {
                if (hasContent) {
                  fire(submitTextCard());
                }
              }}
              placeholder={inlinePlaceholderText}
              value={inlineEditorValue}
              variant="compact"
            />

            <div
              className="absolute right-3 bottom-3 flex justify-end gap-2"
              data-editor-avoid=""
            >
              {hasContent && (
                <>
                  <ShortcutTooltip keys={FOCUS_NOTE_KEYS} label={t("focus")}>
                    <Button
                      aria-keyshortcuts={ariaKeyShortcut(FOCUS_NOTE_KEYS)}
                      aria-label={t("focus")}
                      className="w-8 px-0"
                      onClick={openFocus}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <IconSvg className="size-4" icon={Maximize2} />
                    </Button>
                  </ShortcutTooltip>
                  <Button
                    aria-keyshortcuts={ariaKeyShortcut(SAVE_NOTE_KEYS)}
                    size="sm"
                    type="submit"
                  >
                    {saveLabel}
                    <ShortcutKeys
                      className={PRIMARY_BUTTON_KEYS_CLASS}
                      keys={SAVE_NOTE_KEYS}
                    />
                  </Button>
                </>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </>
  );
}
