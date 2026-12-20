import { useTranslations } from "@teak/i18n/react";
import {
  MARKDOWN_CONTENT_MAX_BYTES,
  markdownContentByteLength,
} from "@teak/shared/markdown";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useState,
} from "react";
import { loadedMarkdownTools, markdownTools } from "@/lib/markdownLater";
import { fire } from "@/lib/scoped";
import { extractFilesFromDataTransfer } from "@/lib/upload/fileDrop";
import { cn } from "@/lib/utils";
import { escapeOutsideCodeSpans } from "./typedHtmlSpans";
import type { MarkdownTextEditorProps } from "./types";

/**
 * Typed HTML escaped as the editor would (`typedHtml.ts`), or, before the
 * Markdown tools have loaded, outside code spans only.
 */
const escapeTypedHtml = (source: string): string => {
  if (!source.includes("<")) {
    return source;
  }
  const tools = loadedMarkdownTools();
  return tools ? tools.escapeTypedHtml(source) : escapeOutsideCodeSpans(source);
};

export interface StandInFocus {
  current: boolean;
}

export function EditorFieldset({
  ariaLabel,
  children,
  className,
  minHeight,
  variant = "document",
}: Pick<
  MarkdownTextEditorProps,
  "ariaLabel" | "className" | "minHeight" | "variant"
> & { children: ReactNode }) {
  const t = useTranslations("textEditor.note");
  return (
    <fieldset
      aria-label={t("editorLabel", { label: ariaLabel ?? t("ariaLabel") })}
      className={cn(
        "teak-markdown-editor w-full min-w-0",
        variant === "modal" && "h-full",
        className
      )}
      data-editor-variant={variant}
      style={
        minHeight
          ? ({ "--teak-editor-min-height": minHeight } as CSSProperties)
          : undefined
      }
    >
      {children}
    </fieldset>
  );
}

export function MarkdownStandIn({
  ariaLabel,
  autoFocus,
  blurOnEscape,
  disabled,
  focus,
  onChange,
  onFocus,
  onLimitExceeded,
  onOpenFullScreen,
  onPasteFiles,
  onSaveShortcut,
  placeholder,
  ref,
  value,
}: MarkdownTextEditorProps & {
  focus: StandInFocus;
  onFocus?: () => void;
  ref?: Ref<HTMLTextAreaElement>;
}) {
  const t = useTranslations("textEditor.note");
  const [escapesHtml] = useState(() => escapeTypedHtml(value) === value);
  const [typed, setTyped] = useState({ markdown: value, text: value });
  const text = typed.markdown === value ? typed.text : value;

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      blurOnEscape &&
      event.key === "Escape" &&
      !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
    ) {
      event.preventDefault();
      event.currentTarget.blur();
      return;
    }
    if (!(event.metaKey || event.ctrlKey) || disabled) {
      return;
    }
    const key = event.key.toLowerCase();
    let shortcut: (() => void) | undefined;
    if (key === "enter") {
      shortcut = onSaveShortcut;
    } else if (key === "e") {
      shortcut = onOpenFullScreen;
    }
    if (shortcut) {
      event.preventDefault();
      shortcut();
    }
  };
  return (
    <textarea
      aria-label={ariaLabel ?? t("ariaLabel")}
      autoFocus={autoFocus}
      className="placeholder:text-muted-foreground block h-full min-h-[var(--teak-editor-min-height,8rem)] w-full resize-none bg-transparent p-1 font-sans leading-[1.65] text-[length:var(--teak-editor-font-size,1rem)] outline-none disabled:cursor-default"
      data-editor-fallback=""
      disabled={disabled}
      onBlur={() => {
        focus.current = false;
      }}
      onChange={(event) => {
        const next = event.target.value;
        const markdown = escapesHtml ? escapeTypedHtml(next) : next;
        if (markdownContentByteLength(markdown) > MARKDOWN_CONTENT_MAX_BYTES) {
          onLimitExceeded?.();
          return;
        }
        setTyped({ markdown, text: next });
        onChange(markdown);
      }}
      onFocus={() => {
        focus.current = true;
        // Typing starts now: fetch the tools that escape typed HTML.
        fire(markdownTools);
        onFocus?.();
      }}
      onKeyDown={handleKeyDown}
      onPaste={(event) => {
        if (!onPasteFiles || event.clipboardData.getData("text/plain")) {
          return;
        }
        const { files } = extractFilesFromDataTransfer(event.clipboardData);
        if (files.length > 0) {
          event.preventDefault();
          onPasteFiles(files);
        }
      }}
      placeholder={placeholder ?? t("placeholder")}
      ref={ref}
      spellCheck
      value={text}
    />
  );
}
