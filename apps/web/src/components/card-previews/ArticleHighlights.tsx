import { useTranslations } from "@teak/i18n/react";
import { anchorContext } from "@teak/shared/highlights/anchor";
import { Effect } from "effect";
import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import {
  findOpenHighlight,
  type OpenedHighlight,
} from "@/hooks/cardHighlights";
import type { CardHighlightsControl } from "@/hooks/useCardHighlights";
import { useIsMobile } from "@/hooks/useIsMobile";
import {
  after,
  fire,
  inNextFrame,
  listen,
  resource,
  useScoped,
  useScopedLayout,
} from "@/lib/scoped";
import { HighlightButton, HighlightNote } from "./ArticleHighlightControls";
import {
  ACTIVE_HIGHLIGHT_NAME,
  type BodyTextIndex,
  canPaintHighlights,
  clipToBody,
  HIGHLIGHT_NAME,
  indexBodyText,
  type PlacedHighlight,
  paintRanges,
  placeHighlights,
  rangeOfSpan,
  spanOfRange,
  textOffsetAtPoint,
} from "./highlightDom";

export interface ReaderHighlightControls {
  dismiss: () => boolean;
  highlightSelection: () => boolean;
}

export interface HighlightJump {
  id: string;
  seq: number;
}

interface Selected {
  end: number;
  left: number;
  quote: string;
  start: number;
  top: number;
}

const BUTTON_WIDTH = 124;
const BUTTON_HEIGHT = 32;
const FLASH_MS = 200;

// Said once per page: the browser lists highlights but can't paint them.
let unsupportedNoticeShown = false;

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export function ArticleHighlights({
  articleKey,
  bodyRef,
  control,
  controlsRef,
  jump,
  rootRef,
  version,
}: {
  articleKey: string;
  bodyRef: RefObject<HTMLElement | null>;
  control: CardHighlightsControl;
  controlsRef?: RefObject<ReaderHighlightControls | null>;
  jump?: HighlightJump | null;
  rootRef: RefObject<HTMLElement | null>;
  version: string;
}) {
  const t = useTranslations("cardPreviews.highlights");
  const isNarrow = useIsMobile();
  const [touch, setTouch] = useState(false);
  const indexRef = useRef<BodyTextIndex | null>(null);
  const [indexed, setIndexed] = useState(0);
  const [selected, setSelected] = useState<Selected | null>(null);
  const [opened, setOpened] = useState<OpenedHighlight | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const placedRef = useRef<PlacedHighlight[]>([]);
  const creating = useRef(false);
  const highlights = control.highlights ?? [];
  const open = findOpenHighlight(highlights, opened);
  const openId = open?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `articleKey` is the article's text changing
  useScoped(
    () =>
      Effect.sync(() => {
        setOpened(null);
      }),
    [articleKey]
  );
  useScoped(
    () =>
      Effect.sync(() => {
        if (opened && !open) {
          setOpened(null);
        }
      }),
    [opened, open]
  );
  const useSheet = touch || isNarrow;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the body's text changing
  useScopedLayout(
    () =>
      Effect.sync(() => {
        const body = bodyRef.current;
        indexRef.current = body ? indexBodyText(body) : null;
        setIndexed((count) => count + 1);
      }),
    [bodyRef, version]
  );

  const placed = useMemo(() => {
    const index = indexRef.current;
    return index && indexed > 0
      ? placeHighlights(index.map.text, highlights)
      : [];
  }, [highlights, indexed]);
  placedRef.current = placed;

  const rangeOf = useCallback((id: string | null) => {
    const index = indexRef.current;
    const spot = id ? placedRef.current.find((item) => item.id === id) : null;
    return index && spot ? rangeOfSpan(index, spot.start, spot.end) : null;
  }, []);

  useScoped(
    () =>
      resource(() => {
        const index = indexRef.current;
        if (!index) {
          return;
        }
        const ranges = placed.flatMap((spot) => {
          const range = rangeOfSpan(index, spot.start, spot.end);
          return range ? [range] : [];
        });
        paintRanges(HIGHLIGHT_NAME, ranges);
        if (
          ranges.length > 0 &&
          !canPaintHighlights() &&
          !unsupportedNoticeShown
        ) {
          unsupportedNoticeShown = true;
          toast(t("unsupported"));
        }
      }),
    [placed, t]
  );

  const activeId = flashId ?? openId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `placed` moves the active range when the text is indexed again
  useScoped(
    () =>
      Effect.sync(() => {
        const range = rangeOf(activeId);
        paintRanges(ACTIVE_HIGHLIGHT_NAME, range ? [range] : []);
      }),
    [activeId, rangeOf, placed]
  );

  useScoped(
    () =>
      resource(() => () => {
        paintRanges(HIGHLIGHT_NAME, []);
        paintRanges(ACTIVE_HIGHLIGHT_NAME, []);
      }),
    []
  );

  useScoped(() => {
    const read = () => {
      const body = bodyRef.current;
      const root = rootRef.current;
      const index = indexRef.current;
      const selection = window.getSelection();
      if (
        !(body && root && index && selection) ||
        selection.isCollapsed ||
        selection.rangeCount === 0
      ) {
        setSelected(null);
        return;
      }
      const clipped = clipToBody(selection.getRangeAt(0), body);
      const span = clipped ? spanOfRange(index, clipped) : null;
      if (!(clipped && span)) {
        setSelected(null);
        return;
      }
      const rects = clipped.getClientRects();
      const last = rects[rects.length - 1] ?? clipped.getBoundingClientRect();
      const frameRect = root.getBoundingClientRect();
      let top = last.top - frameRect.top - BUTTON_HEIGHT - 8;
      if (top < 0) {
        top = last.bottom - frameRect.top + 8;
      }
      const left = Math.min(
        Math.max(0, last.right - frameRect.left - BUTTON_WIDTH / 2),
        Math.max(0, frameRect.width - BUTTON_WIDTH)
      );
      setSelected({ ...span, left, top });
    };
    return inNextFrame(read).pipe(
      Effect.flatMap((schedule) =>
        listen(document, "selectionchange", schedule)
      )
    );
  }, [bodyRef, rootRef]);

  useScoped(() => {
    const body = bodyRef.current;
    if (!body) {
      return Effect.void;
    }
    const onPointerUp = (event: PointerEvent) => {
      setTouch(event.pointerType === "touch");
      const index = indexRef.current;
      if (!index || window.getSelection()?.isCollapsed === false) {
        return;
      }
      const offset = textOffsetAtPoint(index, event.clientX, event.clientY);
      if (offset === null) {
        return;
      }
      const hit = placedRef.current.find(
        (spot) => spot.start <= offset && offset < spot.end
      );
      if (hit) {
        setOpened({ id: hit.id, start: hit.start, end: hit.end });
      }
    };
    return listen(body, "pointerup", onPointerUp);
  }, [bodyRef]);

  const commit = useCallback((): boolean => {
    const index = indexRef.current;
    if (!(selected && index) || control.isFull || creating.current) {
      return Boolean(selected);
    }
    creating.current = true;
    const span = selected;
    window.getSelection()?.removeAllRanges();
    setSelected(null);
    fire(
      control
        .create({
          articleKey,
          quote: span.quote,
          start: span.start,
          end: span.end,
          ...anchorContext(index.map.text, span.start, span.end),
        })
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              creating.current = false;
            })
          )
        )
    );
    return true;
  }, [articleKey, control, selected]);

  useScoped(
    () =>
      resource(() => {
        if (!controlsRef) {
          return;
        }
        controlsRef.current = {
          dismiss: () => {
            if (opened) {
              setOpened(null);
              return true;
            }
            if (!selected) {
              return false;
            }
            window.getSelection()?.removeAllRanges();
            setSelected(null);
            return true;
          },
          highlightSelection: commit,
        };
        return () => {
          controlsRef.current = null;
        };
      }),
    [commit, controlsRef, opened, selected]
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `jump.seq` asks again for the same highlight
  useScoped(() => {
    if (!jump || indexed === 0) {
      return Effect.void;
    }
    const range = rangeOf(jump.id);
    const target =
      range?.startContainer instanceof Element
        ? range.startContainer
        : range?.startContainer.parentElement;
    if (!target) {
      return Effect.void;
    }
    target.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      block: "center",
    });
    setFlashId(jump.id);
    return after(FLASH_MS, () => setFlashId(null));
  }, [jump?.id, jump?.seq, indexed, rangeOf]);

  const anchor = useCallback(() => rangeOf(openId), [openId, rangeOf]);
  return (
    <>
      {selected !== null && (
        <HighlightButton
          disabled={control.isFull}
          left={selected.left}
          onClick={commit}
          sheet={useSheet}
          top={selected.top}
        />
      )}
      {open && (
        <HighlightNote
          anchor={anchor}
          highlight={open}
          key={`${opened?.start}-${opened?.end}`}
          onClose={() => setOpened(null)}
          onRemove={() => {
            setOpened(null);
            fire(control.remove(open));
          }}
          onSave={(note) => fire(control.updateNote(open, note))}
          rootRef={rootRef}
          sheet={useSheet}
        />
      )}
    </>
  );
}
