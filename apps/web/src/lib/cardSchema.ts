import { Schema } from "effect";
import type { CardHighlight } from "@/hooks/cardHighlights";
import type { ClientCard } from "./cardTypes";

/** An opened card, for a component's `props`. */
export const OpenedCard = Schema.declare(
  (value: unknown): value is ClientCard =>
    typeof value === "object" && value !== null && "id" in value
);

export const CardHighlights = Schema.declare(
  (value: unknown): value is readonly CardHighlight[] => Array.isArray(value)
);
