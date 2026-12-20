import { useTranslations } from "@teak/i18n/react";
import { gridImageSrcSet } from "@teak/shared/files/images";
import { ResilientMediaImage } from "../../media";
import { MEDIA_SURFACE, mediaAspectRatio } from "../cardDisplay";

interface GridImagePreviewProps {
  altText?: string;
  cardId?: string;
  compactUrl?: string;
  height?: number;
  imageUrl?: string;
  isPriority?: boolean;
  placeholderColor?: string;
  width?: number;
}

export function GridImagePreview({
  imageUrl,
  compactUrl,
  altText,
  cardId,
  width,
  height,
  isPriority = false,
  placeholderColor,
}: GridImagePreviewProps) {
  const t = useTranslations("cards.previews");
  return (
    <div
      className={MEDIA_SURFACE}
      style={{
        aspectRatio: mediaAspectRatio(width, height, 4 / 3),
        backgroundColor: placeholderColor,
      }}
    >
      {imageUrl ? (
        <ResilientMediaImage
          alt={altText ?? t("imageAlt")}
          cardId={cardId}
          className="h-full w-full object-cover"
          decoding="async"
          fadeIn={!isPriority}
          fetchPriority={isPriority ? "high" : undefined}
          gridTile
          height={height ?? 512}
          loading={isPriority ? "eager" : "lazy"}
          src={imageUrl}
          srcSet={
            gridImageSrcSet(imageUrl) ??
            (compactUrl && compactUrl !== imageUrl
              ? `${compactUrl} 256w, ${imageUrl} 512w`
              : undefined)
          }
          width={width ?? 512}
        />
      ) : (
        <div aria-hidden className="h-full w-full" />
      )}
    </div>
  );
}
