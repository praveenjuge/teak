import { opensOnRead } from "@teak/convex/shared/article";
import { useTranslations } from "@teak/i18n/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { articleReaderState } from "@/components/card-previews";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { PaletteColorsControl } from "@/hooks/usePaletteColors";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";
import type { LinkThumbnailControl } from "../../hooks/useLinkThumbnail";
import { AudioPreview } from "../card-previews/AudioPreview";
import { DocumentPreview } from "../card-previews/DocumentPreview";
import { ImagePreview } from "../card-previews/ImagePreview";
import { LinkPreview } from "../card-previews/LinkPreview";
import { QuotePreview } from "../card-previews/QuotePreview";
import { TextPreview } from "../card-previews/TextPreview";
import { VideoPreview } from "../card-previews/VideoPreview";
import { ShortcutTooltip } from "../shortcuts/ShortcutTooltip";
import type { CardLinkOptions } from "../text-editor/types";
import { CheckedLinkPreview } from "./CheckedLinkPreview";
import { PaletteStage } from "./PaletteStage";

export function CardPreview({
  card,
  cardLinks,
  getCurrentValue,
  paletteColors,
  saveChanges,
  thumbnail,
  updateContent,
}: {
  card: ClientCard;
  cardLinks?: CardLinkOptions;
  getCurrentValue: GetCurrentValue;
  paletteColors?: PaletteColorsControl;
  saveChanges: () => void;
  thumbnail?: LinkThumbnailControl;
  updateContent: (value: string) => void;
}) {
  switch (card.type) {
    case "text":
      return (
        <TextPreview
          card={card}
          cardLinks={cardLinks}
          getCurrentValue={getCurrentValue}
          onContentChange={updateContent}
          onSaveShortcut={saveChanges}
          readOnly={Boolean(card.isDeleted)}
        />
      );
    case "quote":
      return (
        <QuotePreview
          card={card}
          getCurrentValue={getCurrentValue}
          onContentChange={updateContent}
          readOnly={Boolean(card.isDeleted)}
        />
      );
    case "link": {
      const linkThumbnail =
        thumbnail && !card.isDeleted
          ? {
              onFile: (file: File) => thumbnail.replace(file, "drop"),
              uploadingPreviewUrl: thumbnail.uploadingPreviewUrl,
            }
          : undefined;
      return card.pageArchive && !card.isDeleted ? (
        <CheckedLinkPreview
          card={card}
          showScreenshot
          thumbnail={linkThumbnail}
        />
      ) : (
        <LinkPreview card={card} showScreenshot thumbnail={linkThumbnail} />
      );
    }
    case "image":
      return <ImagePreview card={card} />;
    case "video":
      return <VideoPreview card={card} />;
    case "audio":
      return <AudioPreview card={card} />;
    case "document":
      return <DocumentPreview card={card} />;
    case "palette":
      return <PaletteStage card={card} colors={paletteColors} />;
    default:
      return <div className="whitespace-pre-wrap">{card.content}</div>;
  }
}

export const READ_STAGE_CLASS = "px-5 py-8 md:px-10 md:py-12";

/** Preview · Read: the chosen one is filled, so it reads at a glance. */
const STAGE_VIEW_ITEM_CLASS =
  "px-3 data-pressed:bg-foreground data-pressed:text-background data-pressed:hover:bg-foreground/90 data-pressed:hover:text-background";

type StageView = "preview" | "read";

export const useStageView = (
  card: ClientCard | null | undefined,
  open: boolean
) => {
  const [choice, setChoice] = useState<{
    cardId: string;
    view: StageView;
  } | null>(null);
  const available = card ? articleReaderState(card).kind !== "none" : false;
  const fallback: StageView = opensOnRead(
    card?.metadata?.linkCategory?.category
  )
    ? "read"
    : "preview";
  let view: StageView = "preview";
  if (card && available) {
    view = choice?.cardId === card._id ? choice.view : fallback;
  }

  const mainRef = useRef<HTMLElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, [number, number]>());
  const cardId = card?._id;
  const remember = () => {
    if (cardId) {
      positions.current.set(`${cardId}:${view}`, [
        mainRef.current?.scrollTop ?? 0,
        scrollerRef.current?.scrollTop ?? 0,
      ]);
    }
  };
  const setView = (next: StageView) => {
    if (!cardId || next === view) {
      return;
    }
    remember();
    setChoice({ cardId, view: next });
  };
  useLayoutEffect(() => {
    if (!cardId) {
      return;
    }
    const [main, scroller] = positions.current.get(`${cardId}:${view}`) ?? [
      0, 0,
    ];
    if (mainRef.current) {
      mainRef.current.scrollTop = main;
    }
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = scroller;
    }
  }, [cardId, view]);
  useEffect(() => {
    if (!open) {
      positions.current.clear();
      setChoice(null);
    }
  }, [open]);

  return {
    available,
    mainRef,
    scrollerRef,
    setView,
    toggle: () => setView(view === "read" ? "preview" : "read"),
    view,
  };
};

/** The sticky Preview · Read switch over a card that has a reader view. */
export function StageViewToggle({
  stage,
}: {
  stage: Pick<ReturnType<typeof useStageView>, "setView" | "view">;
}) {
  const t = useTranslations("cardModal");
  return (
    <div className="sticky top-0 z-10 flex justify-center bg-background/80 px-5 py-2 backdrop-blur md:px-10">
      <ShortcutTooltip keys={["R"]} label={t("reader.toggleTooltip")}>
        <ToggleGroup
          aria-keyshortcuts="R"
          aria-label={t("reader.viewLabel")}
          onValueChange={([next]) => {
            if (next === "preview" || next === "read") {
              stage.setView(next);
            }
          }}
          size="sm"
          value={[stage.view]}
          variant="outline"
        >
          <ToggleGroupItem className={STAGE_VIEW_ITEM_CLASS} value="preview">
            {t("reader.preview")}
          </ToggleGroupItem>
          <ToggleGroupItem className={STAGE_VIEW_ITEM_CLASS} value="read">
            {t("reader.read")}
          </ToggleGroupItem>
        </ToggleGroup>
      </ShortcutTooltip>
    </div>
  );
}
