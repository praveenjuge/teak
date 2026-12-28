import type { V1Schema } from "@teak/api/operations";
import type { CardTileText } from "@teak/shared/cards/cardTileText";
import type { CardType } from "@teak/shared/constants";
import {
  type FileFormat,
  inferFileFormat,
} from "@teak/shared/files/fileFormats";
import { isFileUnreadable } from "@teak/shared/cards/processingStatus";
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
  /** The picture just uploaded, from this device, until its own has loaded. */
  localPreviewUrl?: string;
  /** On grid pages only, for the web app (`@teak/api/webOnly`). */
  tileText?: CardTileText;
  type: CardType;
};

type StagePadding =
  string | ((card: FileCard & { fileUrl?: string | null }) => string);

interface CardTypeSpec {
  editableText: boolean;
  file: boolean;
  pictureTile: boolean;
  stage: StagePadding;
}

const CENTERED_STAGE =
  "panel:p-10 flex min-h-full items-center justify-center p-5";

const CARD_TYPE_SPECS = {
  text: {
    editableText: true,
    file: false,
    pictureTile: false,
    stage: "panel:px-6 panel:pt-6 mx-auto w-full max-w-3xl px-5 pt-5 pb-6",
  },
  link: {
    editableText: false,
    file: false,
    pictureTile: false,
    stage: "panel:px-6 panel:pt-6 px-5 pt-5",
  },
  image: {
    editableText: false,
    file: true,
    pictureTile: true,
    stage: "panel:p-8 flex min-h-full items-center justify-center p-4",
  },
  video: {
    editableText: false,
    file: true,
    pictureTile: true,
    stage: "flex aspect-video items-center justify-center bg-black",
  },
  audio: {
    editableText: false,
    file: true,
    pictureTile: false,
    stage: CENTERED_STAGE,
  },
  document: {
    editableText: false,
    file: true,
    pictureTile: true,
    stage: (card) =>
      cardFileFormat(card)?.preview === "pdf" && card.fileUrl
        ? "panel:h-[60dvh] panel:px-6 panel:pt-6 panel:pb-0 h-[70dvh] p-2"
        : "panel:px-6 panel:pt-6 panel:pb-2 p-5",
  },
  palette: {
    editableText: false,
    file: false,
    pictureTile: false,
    stage: CENTERED_STAGE,
  },
  quote: {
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

/** Whether a card has a file to download: not one that couldn't be read. */
export const hasFile = (card: {
  fileName?: string | null;
  processingStatus?: Record<string, unknown> | null;
  type?: string;
}): boolean =>
  Boolean(card.fileName) &&
  isFileCardType(card.type) &&
  !isFileUnreadable(card.processingStatus);

export const hasEditableText = (type: string | undefined): boolean =>
  specOf(type)?.editableText === true;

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
