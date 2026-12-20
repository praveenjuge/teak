import { useTranslations } from "@teak/i18n/react";
import { opensOnRead } from "@teak/shared/article";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { makeToggleGroup } from "effect/ui/kit/ToggleGroup";
import type { RefObject } from "react";
import { useRef, useState } from "react";
import { ArticleReader, articleReaderState } from "@/components/card-previews";
import type {
  HighlightJump,
  ReaderHighlightControls,
} from "@/components/card-previews/ArticleHighlights";
import { EffectView } from "@/components/ui/EffectView";
import type { CardHighlightsControl } from "@/hooks/useCardHighlights";
import type { PaletteColorsControl } from "@/hooks/usePaletteColors";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";
import { useScoped, useScopedLayout } from "@/lib/scoped";
import type { LinkThumbnailControl } from "../../hooks/useLinkThumbnail";
import { cardStageClass } from "../../lib/cardTypes";
import { cn } from "../../lib/utils";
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
      return card.archive && !card.isDeleted ? (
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

const StageView = Schema.Literals(["preview", "read"]);
type StageView = typeof StageView.Type;

export const useStageView = (
  card: ClientCard | null | undefined,
  open: boolean
) => {
  const [choice, setChoice] = useState<{
    cardId: string;
    view: StageView;
  } | null>(null);
  const available = card ? articleReaderState(card).kind !== "none" : false;
  const fallback: StageView = opensOnRead(card?.linkCategory ?? undefined)
    ? "read"
    : "preview";
  let view: StageView = "preview";
  if (card && available) {
    view = choice?.cardId === card.id ? choice.view : fallback;
  }

  const mainRef = useRef<HTMLElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, [number, number]>());
  const cardId = card?.id;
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
  useScopedLayout(
    () =>
      Effect.sync(() => {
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
      }),
    [cardId, view]
  );
  useScoped(
    () =>
      Effect.sync(() => {
        if (!open) {
          positions.current.clear();
          setChoice(null);
        }
      }),
    [open]
  );

  return {
    available,
    mainRef,
    scrollerRef,
    setView,
    toggle: () => setView(view === "read" ? "preview" : "read"),
    view,
  };
};

const ViewGroup = makeToggleGroup({ value: StageView });
const viewItems = StageView.literals.map((value) => ({ value }));
const Chosen = Schema.TaggedStruct("Chosen", { value: StageView });
const ViewToggle = Html.component({
  name: "StageViewToggle",
  model: Schema.Struct({}),
  props: Schema.Struct({
    view: StageView,
    preview: Schema.String,
    read: Schema.String,
    label: Schema.String,
  }),
  message: Chosen,
  events: Chosen,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    ViewGroup(h, {
      props: { items: viewItems, value: [h.props.view] },
      // Clicking the active item requests an empty selection. A card always has one view.
      onEmit: ({ value: [value] }) =>
        value ? Chosen.make({ value }) : undefined,
      view: (group) => {
        const root = group.root(
          h.div
            .attrs({
              "data-slot": "toggle-group",
              "data-size": "sm",
              "data-variant": "outline",
              "aria-keyshortcuts": "R",
              "aria-label": h.props.label,
            })
            .class("flex w-fit items-center rounded-md shadow-xs")
        );
        const item = h.button
          .attrs({
            "data-slot": "toggle-group-item",
            "data-size": "sm",
            "data-variant": "outline",
            type: "button",
          })
          .class(
            "border-input hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-ring/50 inline-flex h-8 min-w-0 flex-1 shrink-0 items-center justify-center border border-l-0 bg-transparent px-3 text-sm font-medium whitespace-nowrap transition-[color,box-shadow] outline-none first:rounded-l-md first:border-l last:rounded-r-md focus:z-10 focus-visible:z-10 focus-visible:ring-[3px] data-pressed:bg-foreground data-pressed:text-background data-pressed:hover:bg-foreground/90 data-pressed:hover:text-background"
          );
        return root.children(
          viewItems.map(({ value }) =>
            group.item({ element: item, value }).children(h.props[value])
          )
        );
      },
    }),
});

export function StageViewToggle({
  stage,
}: {
  stage: Pick<ReturnType<typeof useStageView>, "setView" | "view">;
}) {
  const t = useTranslations("cardModal");
  return (
    <div className="bg-background/80 sticky top-0 z-10 flex justify-center px-5 py-2 backdrop-blur md:px-10">
      <ShortcutTooltip keys={["R"]} label={t("reader.toggleTooltip")}>
        <div className="w-fit">
          <EffectView
            component={ViewToggle}
            onEmit={({ value }) => stage.setView(value)}
            props={{
              label: t("reader.viewLabel"),
              view: stage.view,
              preview: t("reader.preview"),
              read: t("reader.read"),
            }}
          />
        </div>
      </ShortcutTooltip>
    </div>
  );
}

export function CardStageMain({
  card,
  cardLinks,
  getCurrentValue,
  highlightJump,
  highlights,
  isReprocessing,
  onReprocess,
  paletteColors,
  readerControls,
  saveChanges,
  stage,
  thumbnail,
  title,
  updateContent,
}: {
  card: ClientCard;
  cardLinks?: CardLinkOptions;
  getCurrentValue: GetCurrentValue;
  highlightJump: HighlightJump | null;
  highlights?: CardHighlightsControl;
  isReprocessing?: boolean;
  onReprocess?: () => void;
  paletteColors?: PaletteColorsControl;
  readerControls: RefObject<ReaderHighlightControls | null>;
  saveChanges: () => void;
  stage: ReturnType<typeof useStageView>;
  thumbnail?: LinkThumbnailControl;
  title: string;
  updateContent: (value: string) => void;
}) {
  const t = useTranslations("cardModal");
  const isDeleted = Boolean(card.isDeleted);
  return (
    <main
      aria-label={t("header.contentLabel", { type: card.type })}
      className={cn(
        "relative min-w-0 md:min-h-0 md:flex-1 md:overflow-y-auto",
        card.type === "image" && "bg-muted/40",
        card.type === "video" && "bg-black"
      )}
      ref={stage.mainRef}
    >
      {stage.available ? <StageViewToggle stage={stage} /> : null}
      {stage.view === "read" ? (
        <div className={READ_STAGE_CLASS}>
          <ArticleReader
            card={card}
            highlightControlsRef={readerControls}
            highlightJump={
              highlightJump?.id &&
              highlights?.highlights?.some(
                (item) => item.id === highlightJump.id
              )
                ? highlightJump
                : null
            }
            highlights={isDeleted ? undefined : highlights}
            key={card.id}
            onRetry={isDeleted ? undefined : onReprocess}
            retrying={isReprocessing}
            title={title}
          />
        </div>
      ) : (
        <div className={cardStageClass(card)}>
          <CardPreview
            card={card}
            cardLinks={cardLinks}
            getCurrentValue={getCurrentValue}
            key={card.id}
            paletteColors={paletteColors}
            saveChanges={saveChanges}
            thumbnail={thumbnail}
            updateContent={updateContent}
          />
        </div>
      )}
    </main>
  );
}
