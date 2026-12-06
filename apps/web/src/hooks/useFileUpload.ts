import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import { api } from "@teak/shared/appApi";
import { useMemo } from "react";
import { appMutation, v1Mutation } from "@/lib/appQueries";
import {
  type FinalizeUploadedCardArgs,
  type UnifiedFileUploadConfig,
  type UploadAndCreateCardArgs,
  useFileUploadCore,
} from "./useFileUploadCore";

export function useFileUpload(config: UnifiedFileUploadConfig = {}) {
  const upload = useTranslations("hooks.upload");
  const errors = useTranslations("errors");
  const translators = useMemo(() => ({ errors, upload }), [errors, upload]);
  const uploadAndCreateCardMutation = useMutation(
    appMutation(api.cards.uploadAndCreateCard)
  ).mutateAsync;
  const finalizeUploadedCardAction = useMutation(
    appMutation(api.cards.finalizeUploadedCard)
  ).mutateAsync;
  // A large file goes up in parts; the bookkeeping around them changes
  // nothing on screen, so it doesn't set queries reading again. The card
  // the upload ends in does (`finalizeUploadedCard`). Starting and joining
  // the parts can be slow, so they run at once instead of in write order.
  const prepareMultipart = useMutation(
    v1Mutation("prepareMultipartUpload", {
      invalidates: "none",
      ordered: false,
    })
  ).mutateAsync;
  const completeMultipart = useMutation(
    v1Mutation("completeMultipartUpload", {
      invalidates: "none",
      ordered: false,
    })
  ).mutateAsync;
  const recordPart = useMutation(
    v1Mutation("recordMultipartPart", { invalidates: "none" })
  ).mutateAsync;

  const uploadAndCreateCard = (args: UploadAndCreateCardArgs) =>
    uploadAndCreateCardMutation(args);

  const finalizeUploadedCard = (args: FinalizeUploadedCardArgs) =>
    finalizeUploadedCardAction({ ...args, source: "web" });

  return useFileUploadCore(
    {
      completeMultipartUpload: ({ sessionId }) =>
        completeMultipart({ params: { sessionId } }),
      finalizeUploadedCard,
      prepareMultipartUpload: (body) => prepareMultipart({ body }),
      recordMultipartPart: ({ sessionId, ...body }) =>
        recordPart({ params: { sessionId }, body }),
      uploadAndCreateCard,
    },
    config,
    translators
  );
}
