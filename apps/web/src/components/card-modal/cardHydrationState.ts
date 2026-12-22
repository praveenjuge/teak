interface InvalidHydratedCardState<HydratedCard> {
  cardId: string | null;
  hasCardData: boolean;
  hydratedCard: HydratedCard | null | undefined;
  open: boolean;
  signedIn: boolean;
}

export function shouldReportInvalidHydratedCard<HydratedCard>({
  cardId,
  hasCardData,
  hydratedCard,
  open,
  signedIn,
}: InvalidHydratedCardState<HydratedCard>) {
  return Boolean(
    open && cardId && !hasCardData && signedIn && hydratedCard === null
  );
}
