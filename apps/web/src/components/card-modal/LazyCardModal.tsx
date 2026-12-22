import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { onDemand } from "../../lib/lazyWithPreload";
import { CardDialog } from "./CardDialog";
import { CardModalSkeleton } from "./CardModalSkeleton";
import type { ConnectedCardModalProps } from "./ConnectedCardModal";
import { cardModalFrameClass } from "./cardModalFrame";

export const LazyConnectedCardModal = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./ConnectedCardModal")),
    (module) => module.ConnectedCardModal
  ),
  (props: ConnectedCardModalProps) => (
    <CardModalLoading
      card={props.card}
      onCancel={props.onCancel}
      open={props.open}
    />
  )
);

export const preloadCardModal = LazyConnectedCardModal.preload;

function CardModalLoading({
  card,
  onCancel,
  open,
}: {
  card?: { content?: string; type?: string } | null;
  onCancel?: () => void;
  open: boolean;
}) {
  const t = useTranslations("cardModal.header");
  return (
    <CardDialog
      busy
      className={cardModalFrameClass(card)}
      onRequestClose={() => onCancel?.()}
      open={open}
      title={t("openingCard")}
    >
      <CardModalSkeleton />
    </CardDialog>
  );
}
