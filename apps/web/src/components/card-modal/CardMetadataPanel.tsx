import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { isCardType } from "@teak/shared/constants";
import { isCardHidden } from "@teak/shared/tags";
import { normalizeHexColor } from "@teak/shared/utils/colorUtils";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { hostForDisplay, normalizeUrlHost } from "@teak/shared/utils/urlHost";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { useId, useMemo } from "react";
import { ChevronDown, EyeOff, Pencil } from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { IconSvg } from "@/components/ui/IconSvg";
import { Spinner } from "@/components/ui/spinner";
import type { CardHighlight } from "@/hooks/useCardHighlights";
import { cardTypeIcons } from "@/lib/cardTypeIcons";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";
import { US_ENGLISH_LOCALE } from "@/lib/englishTranslators";
import { fire } from "@/lib/scoped";
import type { CardTagEditor } from "../../hooks/useCardTagEditor";
import { useFolders } from "../../hooks/useFolders";
import { useStoredFlag } from "../../hooks/useStoredFlag";
import { copyColorHexToClipboard } from "../../lib/clipboard";
import { isImeComposing } from "../../lib/keyboardShortcuts";
import { cn } from "../../lib/utils";
import { FolderDot } from "../folders/FolderDot";
import { ShortcutKeys, ShortcutTooltip } from "../shortcuts/ShortcutTooltip";
import { Insights } from "./CardInsights";
import {
  type CardDetailField,
  getCardDetailSections,
  keyDetailLabels,
} from "./cardDetails";
import { HighlightList } from "./HighlightList";
import { PageArchiveRow, pageArchiveRowState } from "./PageArchiveRow";
import { TagChips } from "./TagChips";

export interface CardTagsControl
  extends Omit<CardTagEditor, "acceptAiTag" | "error"> {
  acceptAiTag?: CardTagEditor["acceptAiTag"];
  error?: string | null;
  inputRef?: RefObject<HTMLInputElement | null>;
}

export interface CardBacklinks {
  hasMore: boolean;
  items: { id: string; title: string | null; type: string }[];
}

export interface SavePdfControl {
  isSaving: boolean;
  save: () => void;
}

export interface CardImageControl {
  busy: boolean;
  onReplace: () => void;
  onReset?: () => void;
}

export interface CardHighlightsPanelControl {
  items: CardHighlight[];
  onJump?: (highlightId: string) => void;
  onRemove: (highlight: CardHighlight) => void;
}

interface CardMetadataPanelProps {
  addedInHeader?: boolean;
  backlinks?: CardBacklinks;
  card: ClientCard;
  getCurrentValue: GetCurrentValue;
  highlights?: CardHighlightsPanelControl;
  image?: CardImageControl;
  notesRef?: RefObject<HTMLTextAreaElement | null>;
  onCommit: () => void;
  onEditLink?: () => void;
  onNotesChange: (notes: string) => void;
  onOpenCard?: (cardId: string) => void;
  onOpenFolders?: () => void;
  onTagClick?: (tag: string) => void;
  tags: CardTagsControl;
}

export const DETAILS_EXPANDED_KEY = "teak.cardModal.detailsExpanded";

function PanelSection({
  action,
  children,
  title,
}: {
  action?: ReactNode;
  children: ReactNode;
  title: string;
}) {
  return (
    <section aria-label={title} className="space-y-1.5">
      <div className="flex h-5 items-center justify-between gap-2">
        <h3 className="text-muted-foreground flex items-center gap-1 text-xs font-medium">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function PropertyRow({
  children,
  label,
  title,
}: {
  children: ReactNode;
  label: string;
  title?: string;
}) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-4">
      <dt className="text-muted-foreground shrink-0">{label}</dt>
      <dd className="min-w-0 truncate text-right" title={title}>
        {children}
      </dd>
    </div>
  );
}

function DetailRows({ fields }: { fields: CardDetailField[] }) {
  return fields.map(({ label, value }) => (
    <PropertyRow key={label} label={label} title={value}>
      {value}
    </PropertyRow>
  ));
}

const ROW_ICON_BUTTON_CLASS =
  "-mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5";

const ROW_TEXT_BUTTON_CLASS =
  "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-muted-foreground transition-colors last:-mr-1.5 hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5";

const OpenSourceCard = Schema.TaggedStruct("OpenSourceCard", {
  id: Schema.String,
});
const BacklinkList = Html.component({
  name: "BacklinkList",
  props: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        title: Schema.NullOr(Schema.String),
        type: Schema.String,
      })
    ),
    canOpen: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: OpenSourceCard,
  events: OpenSourceCard,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.ul.class("-mx-1 space-y-0.5").children(
      ...h.props.items.map(({ id, title, type }) =>
        h.li.key(id).children(
          h.button
            .attrs({ type: "button", title: title ?? undefined })
            .class(
              "hover:bg-foreground/5 flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left text-sm disabled:pointer-events-none"
            )
            .disabled(!h.props.canOpen)
            .on("click", OpenSourceCard.make({ id }))
            .children(
              Icon(h, cardTypeIcons[isCardType(type) ? type : "text"], {
                class: "text-muted-foreground size-3.5 shrink-0",
              }),
              h.span
                .attr("dir", "auto")
                .class("truncate")
                .children(title ?? "")
            )
        )
      )
    ),
});

export function LinkedFromSection({
  backlinks,
  onOpenCard,
}: {
  backlinks?: CardBacklinks;
  onOpenCard?: (cardId: string) => void;
}) {
  const t = useTranslations("cardModal.panel");
  if (!(backlinks && backlinks.items.length > 0)) {
    return null;
  }
  return (
    <PanelSection title={t("linkedFrom")}>
      <EffectView
        component={BacklinkList}
        onEmit={({ id }) => {
          captureEvent("card_backlink_opened");
          onOpenCard?.(id);
        }}
        props={{ items: backlinks.items, canOpen: Boolean(onOpenCard) }}
      />
      {backlinks.hasMore ? (
        <p className="text-muted-foreground px-1 text-xs">{t("andMore")}</p>
      ) : null}
    </PanelSection>
  );
}

export function HighlightsSection({
  card,
  control,
}: {
  card: ClientCard;
  control?: CardHighlightsPanelControl;
}) {
  const t = useTranslations("cardModal.panel");
  if (!(control && control.items.length > 0)) {
    return null;
  }
  return (
    <PanelSection title={t("highlights", { count: control.items.length })}>
      <HighlightList card={card} control={control} />
    </PanelSection>
  );
}

export function CardMetadataPanel({
  addedInHeader = false,
  backlinks,
  card,
  getCurrentValue,
  highlights,
  image,
  notesRef,
  onCommit,
  onEditLink,
  onNotesChange,
  onOpenCard,
  onOpenFolders,
  onTagClick,
  tags,
}: CardMetadataPanelProps) {
  const t = useTranslations("cardModal.panel");
  const td = useTranslations("cardModal.details");
  const tMenu = useTranslations("cardModal.menu");
  const exif = useTranslations("lib.exif");
  const clipboard = useTranslations("lib.clipboard");
  const dateLocale = useIntlLocale(US_ENGLISH_LOCALE);
  const tagErrorId = useId();
  const [isDetailsOpen, setIsDetailsOpen] = useStoredFlag(DETAILS_EXPANDED_KEY);
  const folders = useFolders();
  const cardFolderIds = useMemo(
    () => (card.folderIds ?? []) as string[],
    [card.folderIds]
  );
  const cardFolders = useMemo(
    () => (folders ?? []).filter((folder) => cardFolderIds.includes(folder.id)),
    [cardFolderIds, folders]
  );

  const paletteHexes = [
    ...new Set(
      (card.colors ?? [])
        .map((color) => normalizeHexColor(color.hex))
        .filter((hex): hex is string => Boolean(hex))
    ),
  ];
  const userTags = card.tags ?? [];
  const aiTags = (card.aiTags ?? []).filter((tag) => !userTags.includes(tag));
  const summary = getCurrentValue("aiSummary");
  const sections = getCardDetailSections(card, {
    exif,
    locale: dateLocale,
    t: td,
  });
  const keyLabels = keyDetailLabels(td);
  const keyDetails = sections.details.filter(
    (field) =>
      keyLabels.has(field.label) &&
      !(addedInHeader && field.label === td("added"))
  );
  const moreDetails = [
    ...sections.details.filter((field) => !keyLabels.has(field.label)),
    ...sections.source,
    ...sections.camera,
  ];
  const safeUrl = sanitizeExternalUrl(card.url);
  const safeSourceUrl = sanitizeExternalUrl(card.sourceUrl);
  const sourceHost = normalizeUrlHost(safeSourceUrl);
  const hasDetails =
    Boolean(safeSourceUrl && sourceHost) ||
    Boolean(safeUrl) ||
    Boolean(image) ||
    pageArchiveRowState(card) !== null ||
    keyDetails.length > 0 ||
    moreDetails.length > 0;
  const isDeleted = Boolean(card.isDeleted);
  const hasOrganize = !isDeleted || userTags.length + aiTags.length > 0;

  const handleTagKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event)) {
      return;
    }
    if ((event.key === "Enter" || event.key === ",") && tags.input.trim()) {
      event.preventDefault();
      tags.addTag();
    } else if (
      event.key === "Backspace" &&
      !tags.input &&
      userTags.length > 0
    ) {
      event.preventDefault();
      tags.removeTag(userTags[userTags.length - 1] as string);
    }
  };

  const folderNames = cardFolders.map((folder) => folder.name).join(", ");

  // A note's own text is its notes, so a "Notes" field on it would be a note
  // on a note. It shows only for one that already has notes (from the API).
  const showNotes = card.type !== "text" || Boolean(card.notes);

  return (
    <div className="flex flex-col gap-6 px-5 py-5">
      {showNotes ? (
        <PanelSection title={t("notes")}>
          <div className="relative">
            <textarea
              aria-keyshortcuts={isDeleted ? undefined : "N"}
              aria-label={t("notes")}
              className="peer placeholder:text-muted-foreground/60 hover:bg-foreground/[0.03] focus-visible:bg-background focus-visible:ring-ring/40 -mx-2 block field-sizing-content max-h-72 min-h-9 w-[calc(100%+1rem)] resize-none rounded-md bg-transparent px-2 py-1 text-sm leading-relaxed transition-colors outline-none focus-visible:ring-1"
              dir="auto"
              onBlur={onCommit}
              onChange={(event) => onNotesChange(event.target.value)}
              placeholder={isDeleted ? t("noNotes") : t("notesPlaceholder")}
              readOnly={isDeleted}
              ref={notesRef}
              value={getCurrentValue("notes") ?? ""}
            />
            {!(isDeleted || getCurrentValue("notes")) && (
              <ShortcutKeys
                className="pointer-events-none absolute top-2 right-0 peer-focus:hidden max-sm:hidden"
                keys={["N"]}
              />
            )}
          </div>
        </PanelSection>
      ) : null}

      <HighlightsSection card={card} control={highlights} />

      {cardFolders.length > 0 ? (
        <PanelSection title={t("folders")}>
          <div className="flex flex-wrap items-center gap-1">
            <button
              aria-label={
                isDeleted
                  ? t("inFolders", { folders: folderNames })
                  : t("inFoldersChange", { folders: folderNames })
              }
              className="ring-border hover:bg-foreground/5 inline-flex h-6 max-w-full items-center gap-1.5 rounded-md px-2 text-sm ring-1 ring-inset disabled:pointer-events-none"
              disabled={isDeleted || !onOpenFolders}
              onClick={onOpenFolders}
              title={folderNames}
              type="button"
            >
              <span className="flex shrink-0 -space-x-0.5">
                {cardFolders.slice(0, 3).map((folder) => (
                  <FolderDot color={folder.color} key={folder.id} />
                ))}
              </span>
              <span className="truncate" dir="auto">
                {cardFolders.length === 1
                  ? cardFolders[0]?.name
                  : t("folderOverflow", {
                      count: cardFolders.length - 1,
                      name: cardFolders[0]?.name ?? "",
                    })}
              </span>
            </button>
          </div>
        </PanelSection>
      ) : null}

      {hasOrganize ? (
        <PanelSection
          action={
            isCardHidden(card) && (
              <span
                className="text-muted-foreground inline-flex items-center gap-1 text-xs"
                title={t("hiddenHint")}
              >
                <IconSvg aria-hidden="true" className="size-3" icon={EyeOff} />
                {t("hidden")}
              </span>
            )
          }
          title={t("tags")}
        >
          <div className="flex flex-wrap items-center gap-1">
            <TagChips
              aiTags={aiTags}
              onTagClick={onTagClick}
              readOnly={isDeleted}
              tags={tags}
              userTags={userTags}
            />
            {!isDeleted && (
              <span className="flex min-w-24 flex-1 items-center gap-1">
                <input
                  aria-describedby={tags.error ? tagErrorId : undefined}
                  aria-invalid={tags.error ? true : undefined}
                  aria-keyshortcuts="T"
                  aria-label={t("addTagLabel")}
                  className="peer placeholder:text-muted-foreground/60 focus-visible:bg-background focus-visible:ring-ring/40 aria-invalid:ring-destructive/60 h-6 min-w-0 flex-1 rounded-md bg-transparent px-1.5 text-sm outline-none focus-visible:ring-1 aria-invalid:ring-1"
                  enterKeyHint="done"
                  maxLength={100}
                  onChange={(event) => tags.setInput(event.target.value)}
                  onKeyDown={handleTagKeyDown}
                  placeholder={t("addTagPlaceholder")}
                  ref={tags.inputRef}
                  value={tags.input}
                />
                {tags.input ? null : (
                  <ShortcutKeys
                    className="pointer-events-none peer-focus:hidden max-sm:hidden"
                    keys={["T"]}
                  />
                )}
              </span>
            )}
          </div>
          {tags.error && !isDeleted ? (
            <p
              className="text-destructive mt-1.5 text-xs"
              id={tagErrorId}
              role="alert"
            >
              {tags.error}
            </p>
          ) : null}
        </PanelSection>
      ) : null}

      {summary || (paletteHexes.length > 0 && card.type !== "palette") ? (
        <EffectView
          component={Insights}
          key={card.id}
          onEmit={({ hex }) => fire(copyColorHexToClipboard(hex, clipboard))}
          props={{
            summary: summary ?? null,
            summaryLabel: t("summary"),
            more: t("showMore"),
            less: t("showLess"),
            colorsLabel: t("colors"),
            colors:
              card.type === "palette"
                ? []
                : paletteHexes.map((hex) => ({
                    hex,
                    label: t("copyColor", { hex }),
                  })),
          }}
        />
      ) : null}

      {hasDetails ? (
        <PanelSection title={td("title")}>
          <dl className="text-sm">
            {safeSourceUrl && sourceHost ? (
              <PropertyRow label={td("from")}>
                <a
                  className="block truncate hover:underline hover:underline-offset-2"
                  dir="auto"
                  href={safeSourceUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                  // biome-ignore lint/plugin: the saved page's own title and URL.
                  title={
                    card.sourceTitle
                      ? `${card.sourceTitle}\n${safeSourceUrl}`
                      : safeSourceUrl
                  }
                >
                  {hostForDisplay(sourceHost)}
                </a>
              </PropertyRow>
            ) : null}
            {safeUrl ? (
              <PropertyRow label={td("url")}>
                <span className="flex min-w-0 items-center justify-end gap-1">
                  <a
                    className="block min-w-0 truncate hover:underline hover:underline-offset-2"
                    href={safeUrl}
                    rel="noopener noreferrer"
                    target="_blank"
                    title={card.url ?? undefined}
                  >
                    {card.url?.replace(/^https?:\/\/(www\.)?/, "")}
                  </a>
                  {onEditLink ? (
                    <ShortcutTooltip label={tMenu("editLink")} side="left">
                      <button
                        aria-label={tMenu("editLink")}
                        className={ROW_ICON_BUTTON_CLASS}
                        onClick={onEditLink}
                        type="button"
                      >
                        <IconSvg icon={Pencil} />
                      </button>
                    </ShortcutTooltip>
                  ) : null}
                </span>
              </PropertyRow>
            ) : null}
            {image ? (
              <PropertyRow label={td("image")}>
                <span className="flex items-center justify-end gap-0.5">
                  {image.onReset ? (
                    <button
                      aria-label={tMenu("resetImage")}
                      className={ROW_TEXT_BUTTON_CLASS}
                      disabled={image.busy}
                      onClick={image.onReset}
                      type="button"
                    >
                      {td("resetImage")}
                    </button>
                  ) : null}
                  <button
                    aria-label={tMenu("replaceImage")}
                    className={ROW_TEXT_BUTTON_CLASS}
                    disabled={image.busy}
                    onClick={image.onReplace}
                    type="button"
                  >
                    {image.busy ? <Spinner /> : null}
                    {td("replaceImage")}
                  </button>
                </span>
              </PropertyRow>
            ) : null}
            <PageArchiveRow card={card} />
            <DetailRows fields={keyDetails} />
            {isDetailsOpen ? <DetailRows fields={moreDetails} /> : null}
          </dl>
          {moreDetails.length > 0 ? (
            <button
              aria-expanded={isDetailsOpen}
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs font-medium"
              onClick={() => setIsDetailsOpen((value) => !value)}
              type="button"
            >
              {isDetailsOpen ? td("fewerDetails") : td("moreDetails")}
              <IconSvg
                aria-hidden="true"
                className={cn(
                  "size-3 transition-transform",
                  isDetailsOpen && "rotate-180"
                )}
                icon={ChevronDown}
              />
            </button>
          ) : null}
        </PanelSection>
      ) : null}

      <LinkedFromSection backlinks={backlinks} onOpenCard={onOpenCard} />
    </div>
  );
}
