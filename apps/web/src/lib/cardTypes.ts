import type { V1Schema } from "@teak/api/operations";
import type { CardTileText } from "@teak/shared/cardTileText";
import type { CardType } from "@teak/shared/constants";
import { type FileFormat, inferFileFormat } from "@teak/shared/fileFormats";
import {
  File,
  FileText,
  Image,
  Link,
  Palette,
  Quote,
  type VadivamIcon,
  Video,
  Volume2,
} from "vadivam-react";
import { type LinkTitleTranslator, resolveLinkTitle } from "./linkTitle";
import { loadedMarkdownTools, roughPlainText } from "./markdownLater";

/**
 * A card as `/v1` sends it to the app: a list's card (the grid, pins) with
 * every part `include` adds, or one card read by itself, which adds its
 * links, transcript and signed article links.
 */
export type ClientCard = Omit<
  V1Schema<"CardListItem"> & Partial<V1Schema<"Card">>,
  "type"
> & {
  /** On grid pages only, for the web app (`@teak/api/webOnly`). */
  tileText?: CardTileText;
  type: CardType;
};

type StagePadding =
  | string
  | ((card: FileCard & { fileUrl?: string | null }) => string);

interface CardTypeSpec {
  dialogStage: "media" | "text" | "compact";
  editableText: boolean;
  file: boolean;
  icon: VadivamIcon;
  pictureTile: boolean;
  stage: StagePadding;
}

const CENTERED_STAGE =
  "flex min-h-full items-center justify-center p-5 md:p-10";

const CARD_TYPE_SPECS = {
  text: {
    dialogStage: "text",
    editableText: true,
    file: false,
    icon: FileText,
    pictureTile: false,
    stage: "mx-auto w-full max-w-3xl px-5 pt-5 pb-6 md:px-10 md:pt-10 md:pb-12",
  },
  link: {
    dialogStage: "media",
    editableText: false,
    file: false,
    icon: Link,
    pictureTile: false,
    stage: "px-5 pt-5 pb-6 md:px-10 md:pt-8 md:pb-10",
  },
  image: {
    dialogStage: "media",
    editableText: false,
    file: true,
    icon: Image,
    pictureTile: true,
    stage: "flex min-h-full items-center justify-center p-4 md:h-full md:p-8",
  },
  video: {
    dialogStage: "media",
    editableText: false,
    file: true,
    icon: Video,
    pictureTile: true,
    stage:
      "flex items-center justify-center bg-black max-md:aspect-video md:h-full",
  },
  audio: {
    dialogStage: "compact",
    editableText: false,
    file: true,
    icon: Volume2,
    pictureTile: false,
    stage: CENTERED_STAGE,
  },
  document: {
    dialogStage: "media",
    editableText: false,
    file: true,
    icon: File,
    pictureTile: true,
    stage: (card) =>
      cardFileFormat(card)?.preview === "pdf" && card.fileUrl
        ? "h-[70dvh] p-2 md:h-full md:p-3"
        : "p-5 md:p-8",
  },
  palette: {
    dialogStage: "compact",
    editableText: false,
    file: false,
    icon: Palette,
    pictureTile: false,
    stage: CENTERED_STAGE,
  },
  quote: {
    dialogStage: "compact",
    editableText: true,
    file: false,
    icon: Quote,
    pictureTile: false,
    stage: CENTERED_STAGE,
  },
} as const satisfies Record<CardType, CardTypeSpec>;

const specOf = (type: string | undefined): CardTypeSpec | undefined =>
  type && type in CARD_TYPE_SPECS
    ? CARD_TYPE_SPECS[type as CardType]
    : undefined;

export const isFileCardType = (type: string | undefined): boolean =>
  specOf(type)?.file === true;

export const hasEditableText = (type: string | undefined): boolean =>
  specOf(type)?.editableText === true;

export const cardDialogStage = (
  type: string | undefined
): CardTypeSpec["dialogStage"] => specOf(type)?.dialogStage ?? "compact";

export const cardStageClass = (
  card: FileCard & { fileUrl?: string | null; type?: string }
): string => {
  const stage = specOf(card.type)?.stage ?? CENTERED_STAGE;
  return typeof stage === "function" ? stage(card) : stage;
};

export const showsPictureTile = (type: string | undefined): boolean =>
  specOf(type)?.pictureTile === true;

/** The icon for a card type; a note's for one it doesn't know. */
export const cardTypeIcon = (type: string | undefined): VadivamIcon =>
  specOf(type)?.icon ?? FileText;

interface FileCard {
  fileName?: string | null;
  mimeType?: string | null;
}

export const cardFileFormat = (card: FileCard): FileFormat | null => {
  const { fileName, mimeType } = card;
  if (!(fileName || mimeType)) {
    return null;
  }
  return inferFileFormat({ fileName: fileName || "file", mimeType });
};

export const isGifCard = (card: FileCard): boolean =>
  cardFileFormat(card)?.id === "gif";

interface TitledCard extends FileCard {
  content?: string;
  linkPreviewStatus?: string | null;
  linkPreviewTitle?: string | null;
  metadataTitle?: string | null;
  metadataTitleEdited?: boolean;
  tileText?: CardTileText;
  type?: string;
  url?: string | null;
}

export const linkCardTitle = (
  card: TitledCard,
  t?: LinkTitleTranslator
): string =>
  resolveLinkTitle(
    {
      metadataTitle: card.metadataTitle,
      metadataTitleEdited: card.metadataTitleEdited,
      previewTitle:
        card.linkPreviewStatus === "success"
          ? card.linkPreviewTitle
          : undefined,
      url: card.url,
    },
    t
  );

export const cardTitle = (
  card: TitledCard,
  t?: LinkTitleTranslator
): string => {
  if (card.type === "link") {
    return linkCardTitle(card, t);
  }
  if (isFileCardType(card.type)) {
    return card.metadataTitle || card.fileName || "";
  }
  if (card.metadataTitle) {
    return card.metadataTitle;
  }
  if (card.tileText) {
    return card.tileText.title ?? "";
  }
  const tools = loadedMarkdownTools();
  return tools
    ? tools.contentTitle(card.content)
    : roughPlainText(card.content?.trim().split("\n", 1)[0]);
};

export interface ProcessingStage {
  status?: string;
  [field: string]: unknown;
}

export const processingStage = (
  card: { processingStatus?: Record<string, unknown> | null },
  stage: string
): ProcessingStage | undefined => {
  const value = card.processingStatus?.[stage];
  return typeof value === "object" && value !== null
    ? (value as ProcessingStage)
    : undefined;
};

export type GetCurrentValue = (
  field: "content" | "url" | "notes" | "aiSummary" | "metadataTitle"
) => string | undefined;
