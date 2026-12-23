import type { TeakTranslator } from "@teak/i18n";
import {
  type FileFormat,
  type FileKind,
  inferFileFormat,
} from "@teak/shared/fileFormats";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Archive, Code, ExternalLink, File, FileText } from "vadivam";
import { CardLayout } from "@/components/card-modal/cardModalFrame";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { OpenedCard } from "@/lib/cardSchema";
import type { ClientCard } from "@/lib/cardTypes";
import { I18n } from "@/lib/i18n";
import { FileTextPreview, fileTextProps } from "./FileTextPreview";
import { previewsAsText } from "./fileTextPreviewCache";
import { MEDIA_LOADING_CLASS } from "./ImagePreview";

const previewFactLabels = (
  card: ClientCard,
  t: TeakTranslator<"cardPreviews.document.facts">
): string[] => {
  const preview = card.filePreview;
  if (!preview) {
    return [];
  }

  const facts: string[] = [];
  if (typeof preview.slideCount === "number") {
    facts.push(t("slides", { count: preview.slideCount }));
  }
  if (typeof preview.wordCount === "number") {
    facts.push(t("words", { count: preview.wordCount }));
  }
  if (typeof preview.headingCount === "number" && preview.headingCount > 0) {
    facts.push(t("headings", { count: preview.headingCount }));
  }
  if (typeof preview.lineCount === "number") {
    facts.push(t("lines", { count: preview.lineCount }));
  }
  if (typeof preview.archiveFileCount === "number") {
    facts.push(t("files", { count: preview.archiveFileCount }));
  }
  if (typeof preview.archiveDirectoryCount === "number") {
    facts.push(t("folders", { count: preview.archiveDirectoryCount }));
  }
  if (typeof preview.colorVariableCount === "number") {
    facts.push(t("colorVariables", { count: preview.colorVariableCount }));
  }
  return facts;
};

const KIND_LABEL_KEYS = {
  archive: "archive",
  audio: "audio",
  design: "design",
  image: "image",
  markdown: "markdown",
  motion: "motion",
  office: "office",
  pdf: "pdf",
  source: "source",
  text: "text",
  tokens: "tokens",
} as const satisfies Record<FileKind, string>;

/** Kinds whose label doesn't say which format the file is in. */
const NAMES_FORMAT = new Set<string>([
  "archive",
  "design",
  "office",
  "source",
  "tokens",
]);

/**
 * What the file is, in words people read: "Source code", "JSON · Source
 * code", "CSV · Text file". Never Teak's own ids ("text · text").
 */
export const documentKindLabel = (
  format:
    | Pick<FileFormat, "extension" | "kind" | "language">
    | null
    | undefined,
  storedKind: string | undefined,
  t: TeakTranslator<"cardPreviews.document.kinds">
): string | undefined => {
  const kind = format?.kind ?? storedKind;
  if (!(kind && kind in KIND_LABEL_KEYS)) {
    return;
  }
  const label = t(KIND_LABEL_KEYS[kind as FileKind]);
  const extension = format?.extension.split(".").at(-1)?.toUpperCase();
  const namesFormat =
    NAMES_FORMAT.has(kind) ||
    (format?.language !== undefined &&
      !["markdown", "text"].includes(format.language));
  return extension && namesFormat ? `${extension} · ${label}` : label;
};

const iconForKind = (kind?: string) => {
  if (kind === "archive") {
    return Archive;
  }
  if (["markdown", "source", "tokens"].includes(kind ?? "")) {
    return Code;
  }
  if (["office", "pdf", "text"].includes(kind ?? "")) {
    return FileText;
  }
  return File;
};

const Loaded = Schema.TaggedStruct("Loaded", {});
const Pdf = Html.component({
  name: "PdfPreview",
  props: Schema.Struct({ url: Schema.String, title: Schema.String }),
  model: Schema.Boolean,
  message: Loaded,
}).make({
  init: () => false,
  update: () => true,
  view: (h, loaded) =>
    h.div.class("relative flex h-full w-full flex-col").children(
      !loaded &&
        h.div
          .attrs({ "aria-hidden": "true", "data-slot": "media-loading" })
          .class("absolute inset-0 rounded-xl", MEDIA_LOADING_CLASS),
      // PDF viewers require an unsandboxed frame. Only use the card's file URL.
      h.iframe
        .class("h-full w-full rounded-xl")
        .attrs({ src: h.props.url, title: h.props.title })
        .on("load", Loaded.make({}))
    ),
});

/** A PDF in the browser's own viewer, or a file's facts over its text. */
export const DocumentPreview = Html.component({
  name: "DocumentPreview",
  props: Schema.Struct({ card: OpenedCard, layout: CardLayout }),
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { card, layout } = h.props;
    const { i18n } = h.reads;
    const t = i18n.t("cardPreviews.document");
    const fileName = card.fileName || card.content || t("untitled");
    const { fileUrl } = card;
    const format = inferFileFormat({
      fileName,
      mimeType: card.mimeType || "",
    });
    if (format?.preview === "pdf" && fileUrl) {
      // The viewer's tools don't fit the panel: they'd be cut off, or leave the
      // page half its width. They're there at full size. The viewer reads the
      // address only as it loads, so the key changes too.
      const url = layout === "panel" ? `${fileUrl}#toolbar=0` : fileUrl;
      return h.div.class("contents").children(
        Pdf(h, {
          key: url,
          props: { title: fileName, url },
        })
      );
    }
    const facts = [
      documentKindLabel(
        format,
        card.fileKind ?? undefined,
        i18n.t("cardPreviews.document.kinds")
      ),
      ...previewFactLabels(card, i18n.t("cardPreviews.document.facts")),
    ].filter(Boolean);
    return h.div.class("flex h-full flex-col gap-4").children(
      h.div
        .key("file")
        .class("flex items-center gap-3 rounded-xl border p-4")
        .children(
          Icon(h, iconForKind(format?.kind ?? card.fileKind ?? ""), {
            class: "text-muted-foreground size-5 shrink-0",
          }),
          h.div
            .class("min-w-0 flex-1")
            .children(
              h.p.class("truncate font-medium").children(fileName),
              h.p
                .class("text-muted-foreground text-xs")
                .children(facts.join(" · ") || t("file"))
            ),
          fileUrl &&
            h.a
              .attrs({
                href: fileUrl,
                rel: "noopener noreferrer",
                target: "_blank",
                "data-slot": "button",
              })
              .class(buttonVariants({ size: "sm", variant: "outline" }))
              .children(
                Icon(h, ExternalLink).attr("data-icon", "inline-start"),
                t("openFile")
              )
        ),
      fileUrl &&
        format &&
        previewsAsText(format) &&
        FileTextPreview(h, {
          key: "text",
          props: fileTextProps({ cardId: card.id, fileUrl, format }),
        })
    );
  },
});
