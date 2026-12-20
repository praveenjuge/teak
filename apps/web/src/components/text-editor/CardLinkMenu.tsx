import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import type { Rect } from "effect/ui/kit/Positioning";
import { useId, useRef } from "react";
import { resource, useScoped, useScopedLayout } from "@/lib/scoped";
import { cardTypeIcon } from "../../lib/cardTypes";
import { Button } from "../ui/button";
import type { EditorAnchor } from "./editorPosition";
import { trackEditorPosition } from "./editorPosition";
import type { CardLinkSuggestion } from "./types";

export type CardLinkMenuState =
  | { status: "loading" }
  | { status: "error" }
  | { items: CardLinkSuggestion[]; status: "ready" };

interface CardLinkMenuProps {
  anchor?: EditorAnchor;
  onChoose: (item: CardLinkSuggestion) => void;
  query: string;
  selected: number;
  state: CardLinkMenuState;
}

const MESSAGE_CLASS = "px-2 py-1.5 text-muted-foreground text-sm";
const AVOID_GAP = 4;

/**
 * The part of the viewport the menu may use: above any of the editor's
 * `[data-editor-avoid]` controls (the composer's Save) that sit below the
 * caret, and below those above it (Focus's top bar), so it never covers them.
 */
export function cardLinkMenuBoundary(
  caret: Pick<DOMRect, "bottom" | "top">,
  avoid: Pick<DOMRect, "bottom" | "height" | "top" | "width">[],
  viewport: { height: number; width: number }
): Rect {
  let top = 0;
  let bottom = viewport.height;
  for (const rect of avoid) {
    if (rect.width === 0 || rect.height === 0) {
      continue;
    }
    if (rect.top >= caret.bottom) {
      bottom = Math.min(bottom, rect.top - AVOID_GAP);
    } else if (rect.bottom <= caret.top) {
      top = Math.max(top, rect.bottom + AVOID_GAP);
    }
  }
  return {
    x: 0,
    y: top,
    width: viewport.width,
    height: Math.max(0, bottom - top),
  };
}

const avoidedRects = (editor: HTMLElement) =>
  Array.from(
    editor
      .closest("form, [role='dialog']")
      ?.querySelectorAll<HTMLElement>("[data-editor-avoid]") ?? [],
    (element) => element.getBoundingClientRect()
  );

export function CardLinkMenu({
  anchor,
  onChoose,
  query,
  selected,
  state,
}: CardLinkMenuProps) {
  const t = useTranslations("textEditor.cardLinkMenu");
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const items = state.status === "ready" ? state.items : [];

  useScoped(
    () =>
      resource(() => {
        const editor = anchor?.dom;
        if (!(editor && items[selected])) {
          return;
        }
        editor.setAttribute("aria-controls", id);
        editor.setAttribute("aria-activedescendant", `${id}-${selected}`);
        return () => {
          editor.removeAttribute("aria-controls");
          editor.removeAttribute("aria-activedescendant");
        };
      }),
    [anchor, id, items, selected]
  );

  useScopedLayout(
    () =>
      ref.current && anchor
        ? trackEditorPosition(ref.current, anchor, (rect) =>
            cardLinkMenuBoundary(rect, avoidedRects(anchor.dom), {
              height: window.innerHeight,
              width: window.innerWidth,
            })
          )
        : Effect.void,
    [anchor]
  );

  useScoped(
    () =>
      Effect.sync(() => {
        listRef.current?.children
          .item(selected)
          ?.scrollIntoView({ block: "nearest" });
      }),
    [selected]
  );

  let message: React.ReactNode = null;
  if (state.status === "loading") {
    message = (
      <div aria-busy="true" className="flex items-center gap-2 px-2 py-2">
        <span className="bg-muted size-4 animate-pulse rounded" />
        <span className="bg-muted h-3 w-40 animate-pulse rounded-full" />
        <span className="sr-only">{t("searching")}</span>
      </div>
    );
  } else if (state.status === "error") {
    message = (
      <p className={MESSAGE_CLASS} role="alert">
        {t("searchFailed")}
      </p>
    );
  } else if (items.length === 0) {
    message = (
      <p className={MESSAGE_CLASS} role="status">
        {query.trim() ? t("noMatches") : t("noCards")}
      </p>
    );
  }

  return (
    <div
      className="bg-popover text-popover-foreground fixed z-50 max-h-[clamp(80px,var(--available-height,256px),256px)] w-72 max-w-[calc(100vw-2rem)] overflow-auto rounded-md border p-1 shadow-md"
      data-slot="card-link-menu"
      ref={ref}
    >
      <div
        aria-label={t("label")}
        data-editor-popup=""
        id={id}
        ref={listRef}
        role="listbox"
      >
        {items.map((item, index) => {
          const Icon = cardTypeIcon(item.type);
          return (
            <Button
              aria-selected={selected === index}
              className="w-full justify-start"
              id={`${id}-${index}`}
              key={item.id}
              onClick={() => {
                onChoose(item);
              }}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              role="option"
              title={item.title}
              type="button"
              variant={selected === index ? "secondary" : "ghost"}
            >
              <Icon aria-hidden className="text-muted-foreground" />
              <span className="min-w-0 truncate" dir="auto">
                {item.title}
              </span>
            </Button>
          );
        })}
      </div>
      {message}
    </div>
  );
}
