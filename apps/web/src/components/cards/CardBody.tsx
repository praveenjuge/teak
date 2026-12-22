import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useState } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { linkCardTitle } from "@/lib/cardTypes";
import { fire } from "@/lib/scoped";
import { useMediaUrlRecovery } from "../media";
import { useGridTileSizes } from "../media/gridTileWidth";
import { CardTile, type TileMarks } from "./CardTile";
import { useLinkCardImage } from "./linkCardImage";
import { tileBody, tileSource, tileStrip } from "./tileBody";
import { useTileText } from "./tileText";
import type { CardWithUrls } from "./types";

const NO_MARKS: TileMarks = { done: null, favorited: false };

export function CardBody({
  card,
  isPriority,
  marks = NO_MARKS,
}: {
  card: CardWithUrls;
  isPriority: boolean;
  marks?: TileMarks;
}) {
  const body = useTranslations("cards.body");
  const match = useTranslations("cards.highlightMatch");
  const previews = useTranslations("cards.previews");
  const tLinkTitle = useTranslations("lib.linkTitle");
  const words = useTileText(card);
  const sizes = useGridTileSizes();
  const { image: linkImage, onImageError } = useLinkCardImage(card);

  const source = tileSource(card, linkImage);
  const media = useMediaUrlRecovery({
    cardId: card.id,
    src: source.src,
    srcSet: source.srcSet,
  });
  const strip = useMediaUrlRecovery({
    cardId: card.id,
    src: tileStrip(card)?.url,
  });
  // A card whose picture changed gets to try again.
  const sourceKey = `${source.src} ${source.srcSet ?? ""}`;
  const [failedKey, setFailedKey] = useState<string | null>(null);

  const recover = (url: string) =>
    url === strip.src
      ? strip.retry(url)
      : Effect.tap(media.retry(url), (retrying) =>
          Effect.sync(() => {
            if (!retrying) {
              setFailedKey(sourceKey);
              onImageError(url);
            }
          })
        );

  return (
    <EffectView
      component={CardTile}
      onEmit={({ url }) => fire(recover(url))}
      props={{
        body: tileBody({
          card,
          isPriority,
          linkImage,
          linkTitle: linkCardTitle(card, tLinkTitle),
          media:
            failedKey === sourceKey
              ? { src: null }
              : { src: media.src, srcSet: media.srcSet },
          sizes,
          stripUrl: strip.src,
          t: { body, match, previews },
          words,
        }),
        marks,
      }}
    />
  );
}
