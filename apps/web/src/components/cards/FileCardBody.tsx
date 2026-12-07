import type { ReactNode } from "react";
import { isGifCard } from "../../lib/cardTypes";
import { formatDuration, getFileFormatBadge } from "./cardDisplay";
import { AudioWavePreview } from "./previews/AudioWavePreview";
import { GridDocumentPreview } from "./previews/GridDocumentPreview";
import { GridImagePreview } from "./previews/GridImagePreview";
import { GridVideoPreview } from "./previews/GridVideoPreview";
import type { CardWithUrls } from "./types";

interface FileCardBodyProps {
  card: CardWithUrls;
  isPriority: boolean;
}

export function ImageCardBody({ card, isPriority }: FileCardBodyProps) {
  return (
    <GridImagePreview
      altText={card.content}
      cardId={card.id}
      compactUrl={card.compactUrl ?? undefined}
      height={card.fileHeight ?? undefined}
      imageUrl={
        card.thumbnailUrl ?? card.compactUrl ?? card.fileUrl ?? undefined
      }
      isPriority={isPriority}
      placeholderColor={card.colors?.[0]?.hex}
      width={card.fileWidth ?? undefined}
    />
  );
}

export function VideoCardBody({ card, isPriority }: FileCardBodyProps) {
  const isGif = isGifCard(card);
  return (
    <GridVideoPreview
      cardId={card.id}
      durationLabel={formatDuration(card.fileDuration)}
      height={card.fileHeight ?? undefined}
      isGif={isGif}
      isPriority={isPriority}
      scrub={card.videoScrub ?? undefined}
      scrubUrl={card.videoScrub?.url}
      thumbnailUrl={card.thumbnailUrl ?? undefined}
      videoUrl={card.fileUrl ?? undefined}
      width={card.fileWidth ?? undefined}
    />
  );
}

export function AudioCardBody({ card }: Pick<FileCardBodyProps, "card">) {
  return (
    <AudioWavePreview
      cardId={card.id}
      durationLabel={formatDuration(card.fileDuration)}
      waveformGrid={card.audioWaveform?.grid}
    />
  );
}

export function DocumentCardBody({
  card,
  isPriority,
  marks,
}: FileCardBodyProps & { marks?: ReactNode }) {
  return (
    <GridDocumentPreview
      cardId={card.id}
      fileName={card.fileName || card.content}
      formatBadge={getFileFormatBadge(card.fileName, card.mimeType)}
      height={card.fileHeight ?? undefined}
      isPriority={isPriority}
      marks={marks}
      thumbnailUrl={card.thumbnailUrl ?? undefined}
      width={card.fileWidth ?? undefined}
    />
  );
}
