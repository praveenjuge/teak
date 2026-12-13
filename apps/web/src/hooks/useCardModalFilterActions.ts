import { formatSearchQualifier } from "@teak/shared";
import type { CardType } from "@teak/shared/constants";
import { useCallback } from "react";

export interface UseCardModalFilterActionsOptions {
  addFilter: (filter: CardType) => void;
  addQualifier: (qualifier: string) => void;
  onCloseModal: () => void;
}

export const tagQualifier = (tag: string) =>
  formatSearchQualifier({ key: "tag", value: tag.trim() });

export function createCardModalFilterActions({
  addFilter,
  addQualifier,
  onCloseModal,
}: UseCardModalFilterActionsOptions) {
  return {
    handleCardTypeClick: (cardType: string) => {
      onCloseModal();
      addFilter(cardType as CardType);
    },
    handleTagClick: (tag: string) => {
      if (!tag.trim()) {
        return;
      }
      onCloseModal();
      addQualifier(tagQualifier(tag));
    },
  };
}

export function useCardModalFilterActions({
  addFilter,
  addQualifier,
  onCloseModal,
}: UseCardModalFilterActionsOptions) {
  const handleCardTypeClick = useCallback(
    (cardType: string) =>
      createCardModalFilterActions({
        addFilter,
        addQualifier,
        onCloseModal,
      }).handleCardTypeClick(cardType),
    [addFilter, addQualifier, onCloseModal]
  );

  const handleTagClick = useCallback(
    (tag: string) =>
      createCardModalFilterActions({
        addFilter,
        addQualifier,
        onCloseModal,
      }).handleTagClick(tag),
    [addFilter, addQualifier, onCloseModal]
  );

  return {
    handleCardTypeClick,
    handleTagClick,
  };
}
