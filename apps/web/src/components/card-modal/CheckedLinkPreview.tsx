import { useQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { LinkPreview } from "@/components/card-previews";
import { cardQueries } from "@/lib/queries/cards";

export function CheckedLinkPreview(
  props: Omit<ComponentProps<typeof LinkPreview>, "linkState">
) {
  const linkState = useQuery(
    cardQueries.linkCheck({
      cardId: props.card._id,
    })
  ).data;
  return <LinkPreview {...props} linkState={linkState} />;
}
