import type { V1Schema } from "@teak/api/operations";
import type { CardTileText } from "@teak/shared/cardTileText";
import type { CardType } from "@teak/shared/constants";
import { type FileFormat, inferFileFormat } from "@teak/shared/fileFormats";
import type { IconNode } from "vadivam";
import { cardTypeIcons } from "./cardTypeIcons";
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
  pictureTile: boolean;
  stage: StagePadding;
}

const CENTERED_STAGE =
  "modal:p-10 panel:p-10 flex min-h-full items-center justify-center p-5";

const CARD_TYPE_SPECS = {
  text: {
    dialogStage: "text",
    editableText: true,
    file: false,
    pictureTile: false,
    stage:
      "modal:px-10 modal:pt-10 modal:pb-12 panel:px-6 panel:pt-6 mx-auto w-full max-w-3xl px-5 pt-5 pb-6",
  },
  link: {
    dialogStage: "media",
    editableText: false,
    file: false,
    pictureTile: false,
    stage: "modal:px-10 modal:pt-8 modal:pb-10 panel:px-6 panel:pt-6 px-5 pt-5",
  },
  image: {
    dialogStage: "media",
    editableText: false,
    file: true,
    pictureTile: true,
    stage:
      "modal:h-full modal:p-8 panel:p-8 flex min-h-full items-center justify-center p-4",
  },
  video: {
    dialogStage: "media",
    editableText: false,
    file: true,
    pictureTile: true,
    stage:
      "modal:aspect-auto modal:h-full flex aspect-video items-center justify-center bg-black",
  },
  audio: {
    dialogStage: "compact",
    editableText: false,
    file: true,
    pictureTile: false,
    stage: CENTERED_STAGE,
  },
  document: {
    dialogStage: "media",
    editableText: false,
    file: true,
    pictureTile: true,
    stage: (card) =>
      cardFileFormat(card)?.preview === "pdf" && card.fileUrl
        ? "modal:h-full modal:p-3 panel:h-[60dvh] panel:px-6 panel:pt-6 panel:pb-0 h-[70dvh] p-2"
        : "modal:p-8 panel:px-6 panel:pt-6 panel:pb-2 p-5",
  },
  palette: {
    dialogStage: "compact",
    editableText: false,
    file: false,
    pictureTile: false,
    stage: CENTERED_STAGE,
  },
  quote: {
    dialogStage: "compact",
    editableText: true,
    file: false,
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
export const cardTypeIcon = (type: string | undefined): IconNode =>
  type && type in cardTypeIcons
    ? cardTypeIcons[type as CardType]
    : cardTypeIcons.text;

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
