import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import {
  type FileFormat,
  type FileKind,
  inferFileFormat,
} from "@teak/shared/fileFormats";
import { useState } from "react";
import { Archive, Code, ExternalLink, File, FileText } from "vadivam-react";
import { Button } from "@/components/ui/button";
import type { ClientCard } from "@/lib/cardTypes";
import { FileTextPreview } from "./FileTextPreview";
import { previewsAsText } from "./fileTextPreviewCache";
import { MEDIA_LOADING_CLASS } from "./ImagePreview";

interface DocumentPreviewProps {
  card: ClientCard;
}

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

export function DocumentPreview({ card }: DocumentPreviewProps) {
  const t = useTranslations("cardPreviews.document");
  const tFacts = useTranslations("cardPreviews.document.facts");
  const tKinds = useTranslations("cardPreviews.document.kinds");
  const fileName = card.fileName || card.content || t("untitled");
  const mimeType = card.mimeType || "";
  const fileUrl = card.fileUrl;
  const format = inferFileFormat({ fileName, mimeType });
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  if (format?.preview === "pdf" && fileUrl) {
    const loading = loadedUrl !== fileUrl;
    return (
      <div className="relative flex h-full w-full flex-col">
        {loading ? (
          <div
            aria-hidden="true"
            className={`absolute inset-0 rounded-xl ${MEDIA_LOADING_CLASS}`}
            data-slot="media-loading"
          />
        ) : null}
        {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: load only hides the placeholder; the frame takes no input from it */}
        {/* biome-ignore lint/security/useIframeSandbox: browsers don't show PDFs in a sandboxed frame, and the source is the card's own file URL */}
        <iframe
          className="h-full w-full rounded-xl"
          onLoad={() => setLoadedUrl(fileUrl)}
          src={fileUrl}
          title={fileName}
        />
      </div>
    );
  }

  const Icon = iconForKind(format?.kind ?? card.fileKind ?? undefined);
  const facts = previewFactLabels(card, tFacts);

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex items-center gap-3 rounded-xl border p-4">
        <Icon className="text-muted-foreground size-5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{fileName}</p>
          <p className="text-muted-foreground text-xs">
            {[
              documentKindLabel(format, card.fileKind ?? undefined, tKinds),
              ...facts,
            ]
              .filter(Boolean)
              .join(" · ") || t("file")}
          </p>
        </div>
        {fileUrl ? (
          <Button
            render={
              <a href={fileUrl} rel="noopener noreferrer" target="_blank">
                <ExternalLink data-icon="inline-start" />
                {t("openFile")}
              </a>
            }
            size="sm"
            variant="outline"
          />
        ) : null}
      </div>

      {fileUrl && format && previewsAsText(format) ? (
        <FileTextPreview cardId={card.id} fileUrl={fileUrl} format={format} />
      ) : null}
    </div>
  );
}
