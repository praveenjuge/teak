import type { TeakTranslator } from "@teak/shared/i18n";
import { isCardType } from "@teak/shared/constants";
import type { FolderColor } from "@teak/shared/cards/folders";
import { isCardHidden } from "@teak/shared/cards/tags";
import { normalizeHexColor } from "@teak/shared/utils/colorUtils";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import {
  hostForDisplay,
  normalizeUrlHost,
  urlHostForDisplay,
} from "@teak/shared/utils/urlHost";
import { Effect, Layer, Option, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import type * as View from "effect/ui/View";
import { ChevronDown, EyeOff, LoaderCircle } from "vadivam";
import { RemoveHighlight } from "@/components/card-previews/highlightCommands";
import { cardTypeLabel } from "@/components/cards/cardTypeLabel";
import { Favicon } from "@/components/media/Favicon";
import { getFaviconUrl } from "@/components/media/faviconUrl";
import { Icon } from "@/components/ui/Icon";
import { kbdGroup } from "@/components/ui/parts";
import { dataOf } from "@/lib/appStore/store";
import type { AppServices } from "@/lib/appStore/ui";
import { CardHighlights, OpenedCard } from "@/lib/cardSchema";
import { cardTypeIcons } from "@/lib/cardTypeIcons";
import type { ClientCard } from "@/lib/cardTypes";
import { CopyText } from "@/lib/clipboardCommand";
import { US_ENGLISH_LOCALE } from "@/lib/englishTranslators";
import { Folders } from "@/lib/folderCommands";
import { FOLDER_DOT_CLASSES } from "@/lib/folders";
import { I18n, type Translations } from "@/lib/i18n";
import { Flag, readNow, storedKey } from "@/lib/storage";
import { ActionButton } from "./CardActionButton";
import { Insights } from "./CardInsights";
import { CardTagField } from "./CardTagField";
import {
  type CardDetailField,
  getCardDetailSections,
  keyDetailLabels,
} from "./cardDetails";
import { panelFieldAttribute } from "./cardModalKeys";
import { HighlightList } from "./HighlightList";
import { PageArchiveRow, pageArchiveRowState } from "./PageArchiveRow";

const Backlinks = Schema.Struct({
  hasMore: Schema.Boolean,
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.NullOr(Schema.String),
      type: Schema.String,
    })
  ),
});

export type CardBacklinks = typeof Backlinks.Type;

export const panelProps = {
  backlinks: Schema.NullOr(Backlinks),
  canEditLink: Schema.Boolean,
  canJump: Schema.Boolean,
  /** Whether the card's type shows every card of that type. */
  canPickType: Schema.Boolean,
  card: OpenedCard,
  highlights: CardHighlights,
  /** A link's picture, when it can be changed. */
  image: Schema.NullOr(
    Schema.Struct({ busy: Schema.Boolean, canReset: Schema.Boolean })
  ),
  notes: Schema.String,
  summary: Schema.NullOr(Schema.String),
};
const Props = Schema.Struct(panelProps);
type Props = typeof Props.Type;

export const panelEvents = {
  ChangedNotes: { value: Schema.String },
  ClickedEditLink: {},
  ClickedFolders: {},
  ClickedReplaceImage: {},
  ClickedResetImage: {},
  Jumped: { id: Schema.String },
  LeftNotes: {},
  OpenedBacklink: { id: Schema.String },
  PickedTag: { tag: Schema.String },
  PickedType: {},
};
const Events = UiSchema.TaggedEnum(panelEvents);
const Message = UiSchema.TaggedEnum({
  ...panelEvents,
  ClickedColor: { hex: Schema.String },
  RemovedHighlight: { id: Schema.String },
  ToggledDetails: {},
});
type H = Html.H<typeof Message.Type>;
type Part = View.Children<typeof Message.Type, AppServices>[number];

const DETAILS_EXPANDED = storedKey(
  "local",
  "teak.cardModal.detailsExpanded",
  Flag
);

class KeepDetailsOpen extends Command.Service<KeepDetailsOpen>()(
  "cards/KeepDetailsOpen",
  { args: { open: Schema.Boolean } }
) {
  // Private windows and blocked storage keep it for this visit only.
  static readonly layer = this.toLayer(({ open }) =>
    Effect.ignore(DETAILS_EXPANDED.write(open))
  );
}

const ROW_TEXT_BUTTON_CLASS =
  "inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-muted-foreground transition-colors last:-mr-1.5 hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5";

const section = (
  h: H,
  { action, title }: { action?: Part; title: string },
  ...children: Part[]
) =>
  h.section
    .attr("aria-label", title)
    .class("space-y-1.5")
    .children(
      h.div
        .class("flex h-5 items-center justify-between gap-2")
        .children(
          h.h3
            .class(
              "text-muted-foreground flex items-center gap-1 text-xs font-medium"
            )
            .children(title),
          action
        ),
      ...children
    );

const row = (
  h: H,
  { label, title }: { label: string; title?: string },
  ...children: Part[]
) =>
  h.div.class("flex min-h-7 items-center justify-between gap-4").children(
    h.dt.class("text-muted-foreground shrink-0").children(label),
    h.dd
      .attr("title", title)
      .class("min-w-0 truncate text-right")
      .children(...children)
  );

const detailRows = (h: H, fields: readonly CardDetailField[]) =>
  fields.map(({ label, value }) => row(h, { label, title: value }, value));

function notesSection(
  h: H,
  t: TeakTranslator<"cardModal.panel">,
  { card, notes }: Props
) {
  const readOnly = Boolean(card.isDeleted);
  return section(
    h,
    { title: t("notes") },
    h.div.class("relative").children(
      h.textarea
        .attrs({
          ...panelFieldAttribute("notes"),
          "aria-keyshortcuts": readOnly ? undefined : "N",
          "aria-label": t("notes"),
          dir: "auto",
          placeholder: readOnly ? t("noNotes") : t("notesPlaceholder"),
          readonly: readOnly ? "" : undefined,
        })
        .class(
          "peer placeholder:text-muted-foreground/60 hover:bg-foreground/[0.03] focus-visible:bg-background focus-visible:ring-ring/40 -mx-2 block field-sizing-content max-h-72 min-h-9 w-[calc(100%+1rem)] resize-none rounded-md bg-transparent px-2 py-1 text-sm leading-relaxed transition-colors outline-none focus-visible:ring-1"
        )
        .value(notes)
        .on("input", ({ value }) => Message.ChangedNotes({ value }))
        .on("blur", Message.LeftNotes()),
      !(readOnly || notes) &&
        kbdGroup(h, ["N"], {
          class:
            "pointer-events-none absolute top-2 right-0 peer-focus:hidden max-sm:hidden",
        })
    )
  );
}

function folderSection(
  h: H,
  t: TeakTranslator<"cardModal.panel">,
  folders: readonly { color?: FolderColor | null; id: string; name: string }[],
  readOnly: boolean
) {
  const names = folders.map((folder) => folder.name).join(", ");
  const [first] = folders;
  return section(
    h,
    { title: t("folders") },
    h.div.class("flex flex-wrap items-center gap-1").children(
      h.button
        .attrs({
          "aria-label": t(readOnly ? "inFolders" : "inFoldersChange", {
            folders: names,
          }),
          title: names,
          type: "button",
        })
        .class(
          "ring-border hover:bg-foreground/5 inline-flex h-6 max-w-full items-center gap-1.5 rounded-md px-2 text-sm ring-1 ring-inset disabled:pointer-events-none"
        )
        .disabled(readOnly)
        .on("click", Message.ClickedFolders())
        .children(
          h.span.class("flex shrink-0 -space-x-0.5").children(
            ...folders.slice(0, 3).map(({ color, id }) =>
              h.span
                .key(id)
                .attr("aria-hidden", "true")
                .class(
                  "size-2.5 inline-block shrink-0 rounded-full",
                  color
                    ? FOLDER_DOT_CLASSES[color]
                    : "border-muted-foreground/50 border-[1.5px]"
                )
            )
          ),
          h.span
            .attr("dir", "auto")
            .class("truncate")
            .children(
              folders.length === 1
                ? (first?.name ?? "")
                : t("folderOverflow", {
                    count: folders.length - 1,
                    name: first?.name ?? "",
                  })
            )
        )
    )
  );
}

function tagSection(
  h: H,
  t: TeakTranslator<"cardModal.panel">,
  card: ClientCard
) {
  const tagged = {
    aiTags: card.aiTags ?? [],
    id: card.id,
    isHidden: Boolean(card.isHidden),
    tags: card.tags ?? [],
  };
  if (card.isDeleted && !(tagged.tags.length || tagged.aiTags.length)) {
    return;
  }
  const hidden =
    isCardHidden(card) &&
    h.span
      .attr("title", t("hiddenHint"))
      .class("text-muted-foreground inline-flex items-center gap-1 text-xs")
      .children(Icon(h, EyeOff, { class: "size-3" }), t("hidden"));
  return section(
    h,
    { action: hidden, title: t("tags") },
    CardTagField(h, {
      key: "tags",
      onEmit: ({ tag }) => Message.PickedTag({ tag }),
      props: { card: tagged, readOnly: Boolean(card.isDeleted) },
    })
  );
}

function insights(
  h: H,
  t: TeakTranslator<"cardModal.panel">,
  { card, summary }: Props
) {
  const hexes =
    card.type === "palette"
      ? []
      : [
          ...new Set(
            (card.colors ?? [])
              .map((color) => normalizeHexColor(color.hex))
              .filter((hex): hex is string => Boolean(hex))
          ),
        ];
  if (!(summary || hexes.length)) {
    return;
  }
  return Insights(h, {
    key: `insights-${card.id}`,
    onEmit: ({ hex }) => Message.ClickedColor({ hex }),
    props: {
      colors: hexes.map((hex) => ({ hex, label: t("copyColor", { hex }) })),
      colorsLabel: t("colors"),
      less: t("showLess"),
      more: t("showMore"),
      summary,
      summaryLabel: t("summary"),
    },
  });
}

const outsideLink = (h: H, href: string, title: string | undefined) =>
  h.a
    .attrs({ href, rel: "noopener noreferrer", target: "_blank", title })
    .class("block min-w-0 truncate hover:underline hover:underline-offset-2");

function typeRow(h: H, { t }: Translations, { canPickType, card }: Props) {
  const details = t("cardModal.details");
  return row(
    h,
    { label: details("type") },
    h.button
      .attrs({
        title: details("showAllOfType", { type: card.type }),
        type: "button",
      })
      .class(ROW_TEXT_BUTTON_CLASS)
      .disabled(!canPickType)
      .on("click", Message.PickedType())
      .children(
        Icon(h, cardTypeIcons[card.type]),
        cardTypeLabel(card.type, t("cards.types"))
      )
  );
}

function linkRow(h: H, { t }: Translations, { canEditLink, card }: Props) {
  const url = sanitizeExternalUrl(card.url);
  if (!url) {
    return;
  }
  const editLabel = t("cardModal.menu")("editLink");
  const hostname = urlHostForDisplay(card.url);
  return row(
    h,
    { label: t("cardModal.details")("url") },
    h.span.class("flex min-w-0 items-center justify-end gap-1.5").children(
      hostname &&
        Favicon(h, {
          key: "favicon",
          props: { class: "size-3.5", src: getFaviconUrl(hostname) ?? null },
        }),
      outsideLink(h, url, card.url ?? undefined).children(
        card.url?.replace(/^https?:\/\/(www\.)?/, "") ?? ""
      ),
      canEditLink &&
        ActionButton(h, {
          key: "edit-link",
          onEmit: () => Message.ClickedEditLink(),
          props: {
            className:
              "-mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5",
            id: "editLink",
            label: editLabel,
            side: "left",
          },
        })
    )
  );
}

function imageRow(
  h: H,
  { t }: Translations,
  { busy, canReset }: NonNullable<Props["image"]>
) {
  const details = t("cardModal.details");
  const menu = t("cardModal.menu");
  const button = (label: string) =>
    h.button
      .attrs({ "aria-label": label, type: "button" })
      .class(ROW_TEXT_BUTTON_CLASS)
      .disabled(busy);
  return row(
    h,
    { label: details("image") },
    h.span.class("flex items-center justify-end gap-0.5").children(
      canReset &&
        button(menu("resetImage"))
          .on("click", Message.ClickedResetImage())
          .children(details("resetImage")),
      button(menu("replaceImage"))
        .on("click", Message.ClickedReplaceImage())
        .children(
          busy && Icon(h, LoaderCircle, { class: "size-4 animate-spin" }),
          details("replaceImage")
        )
    )
  );
}

function detailsSection(h: H, i18n: Translations, props: Props, open: boolean) {
  const { card, image } = props;
  const t = i18n.t("cardModal.details");
  const sections = getCardDetailSections(card, {
    exif: i18n.t("lib.exif"),
    locale: i18n.intl ?? US_ENGLISH_LOCALE,
    t,
  });
  const keyLabels = keyDetailLabels(t);
  const first = sections.details.filter(({ label }) => keyLabels.has(label));
  const more = [
    ...sections.details.filter(({ label }) => !keyLabels.has(label)),
    ...sections.camera,
  ];
  const source = sanitizeExternalUrl(card.sourceUrl);
  const sourceHost = source && normalizeUrlHost(source);
  const archive = pageArchiveRowState(card);
  const rows = [
    typeRow(h, i18n, props),
    source &&
      sourceHost &&
      row(
        h,
        { label: t("from") },
        outsideLink(
          h,
          source,
          card.sourceTitle ? `${card.sourceTitle}\n${source}` : source
        )
          .attr("dir", "auto")
          .children(hostForDisplay(sourceHost))
      ),
    linkRow(h, i18n, props),
    ...detailRows(h, sections.source),
    image && imageRow(h, i18n, image),
    archive &&
      PageArchiveRow(h, {
        key: `archive-${archive.kind}`,
        props: { state: archive },
      }),
    ...detailRows(h, first),
  ];
  return section(
    h,
    { title: t("title") },
    h.dl
      .class("text-sm")
      .children(...rows, ...(open ? detailRows(h, more) : [])),
    more.length > 0 &&
      h.button
        .attrs({ "aria-expanded": open ? "true" : "false", type: "button" })
        .class(
          "text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs font-medium"
        )
        .on("click", Message.ToggledDetails())
        .children(
          t(open ? "fewerDetails" : "moreDetails"),
          Icon(h, ChevronDown, {
            class: open
              ? "size-3 transition-transform rotate-180"
              : "size-3 transition-transform",
          })
        )
  );
}

const backlinkSection = (
  h: H,
  t: TeakTranslator<"cardModal.panel">,
  { hasMore, items }: typeof Backlinks.Type
) =>
  section(
    h,
    { title: t("linkedFrom") },
    h.ul.class("-mx-1 space-y-0.5").children(
      ...items.map(({ id, title, type }) =>
        h.li.key(id).children(
          h.button
            .attrs({ title: title ?? undefined, type: "button" })
            .class(
              "hover:bg-foreground/5 flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left text-sm disabled:pointer-events-none"
            )
            .on("click", Message.OpenedBacklink({ id }))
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
    hasMore &&
      h.p.class("text-muted-foreground px-1 text-xs").children(t("andMore"))
  );

/** What the card dialog says about a card, beside the card itself. */
export const CardPanel = Html.component({
  name: "CardPanel",
  props: Props,
  model: Schema.Struct({ detailsOpen: Schema.Boolean }),
  message: Message,
  events: Events,
  reads: { folders: Folders, i18n: I18n },
})
  .make({
    init: () => ({
      detailsOpen: Option.getOrElse(readNow(DETAILS_EXPANDED), () => false),
    }),
    update: ($, event) => {
      switch (event._tag) {
        case "ToggledDetails": {
          const detailsOpen = !$.model.detailsOpen;
          return $.evolve({ detailsOpen }).run(
            KeepDetailsOpen.make({ open: detailsOpen })
          );
        }
        case "RemovedHighlight": {
          const highlight = $.props.highlights.find(
            ({ id }) => id === event.id
          );
          return highlight
            ? $.run(RemoveHighlight.make({ highlight }))
            : $.model;
        }
        case "ClickedColor": {
          const t = $.reads.i18n.t("lib.clipboard");
          return $.run(
            CopyText.make({
              copied: t("copiedColor", { hex: event.hex }),
              failed: t("copyFailed"),
              text: event.hex,
            })
          );
        }
        default:
          return $.emit(event);
      }
    },
    view: (h, { detailsOpen }) => {
      const p = h.props;
      const { card } = p;
      const { i18n } = h.reads;
      const t = i18n.t("cardModal.panel");
      const folderIds: readonly string[] = card.folderIds ?? [];
      const folders = (dataOf(h.reads.folders) ?? []).filter(({ id }) =>
        folderIds.includes(id)
      );
      return h.div.class("panel:px-6 flex flex-col gap-6 px-5 py-5").children(
        // A note's own text is its notes, so a "Notes" field on it would be a
        // note on a note. It shows only for one that already has notes (from
        // the API).
        (card.type !== "text" || Boolean(card.notes)) && notesSection(h, t, p),
        p.highlights.length > 0 &&
          section(
            h,
            { title: t("highlights", { count: p.highlights.length }) },
            HighlightList(h, {
              key: "highlights",
              onEmit: (event) =>
                event._tag === "Jumped"
                  ? Message.Jumped({ id: event.id })
                  : Message.RemovedHighlight({ id: event.id }),
              props: {
                canJump: p.canJump,
                canRemove: !card.isDeleted,
                hasArticle: Boolean(card.article),
                items: p.highlights,
              },
            })
          ),
        folders.length > 0 &&
          folderSection(h, t, folders, Boolean(card.isDeleted)),
        tagSection(h, t, card),
        insights(h, t, p),
        detailsSection(h, i18n, p, detailsOpen),
        p.backlinks &&
          p.backlinks.items.length > 0 &&
          backlinkSection(h, t, p.backlinks)
      );
    },
  })
  .pipe(
    Component.provide(Layer.mergeAll(KeepDetailsOpen.layer, CopyText.layer))
  );
