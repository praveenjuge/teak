import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useMemo } from "react";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
import { refusalOf } from "@/lib/v1Errors";
import {
  type FinalizeUploadedCardArgs,
  type UnifiedFileUploadConfig,
  type UploadAndCreateCardArgs,
  useFileUploadCore,
} from "./useFileUploadCore";

/** A refused `/v1` call as the upload steps report it. */
const refusal = (error: unknown) => {
  const refused = refusalOf(error);
  return refused
    ? Effect.succeed({
        success: false as const,
        error: refused.message,
        errorCode: refused.code,
      })
    : Effect.fail(error);
};

export function useFileUpload(config: UnifiedFileUploadConfig = {}) {
  const upload = useTranslations("hooks.upload");
  const errors = useTranslations("errors");
  const translators = useMemo(() => ({ errors, upload }), [errors, upload]);
  // Signing the upload changes nothing on screen; the card it ends in does.
  const createUpload = useMutation(
    v1Mutation("createUpload", { invalidates: "none", ordered: false })
  ).run;
  const createCard = useMutation(v1Mutation("createCard")).run;
  // A large file goes up in parts; the bookkeeping around them changes
  // nothing on screen, so it doesn't set queries reading again. The card
  // the upload ends in does (`finalizeUploadedCard`). Starting and joining
  // the parts can be slow, so they run at once instead of in write order.
  const prepareMultipart = useMutation(
    v1Mutation("prepareMultipartUpload", {
      invalidates: "none",
      ordered: false,
    })
  ).run;
  const completeMultipart = useMutation(
    v1Mutation("completeMultipartUpload", {
      invalidates: "none",
      ordered: false,
    })
  ).run;
  const recordPart = useMutation(
    v1Mutation("recordMultipartPart", { invalidates: "none" })
  ).run;

  const uploadAndCreateCard = ({
    fileName,
    fileSize,
    fileType,
  }: UploadAndCreateCardArgs) =>
    createUpload({ body: { fileName, fileSize, mimeType: fileType } }).pipe(
      Effect.map(({ fileKey, uploadUrl }) => ({
        success: true as const,
        uploadKey: fileKey,
        uploadUrl,
      })),
      Effect.catch(refusal)
    );

  const finalizeUploadedCard = ({
    additionalMetadata,
    cardType,
    content,
    fileEtag,
    fileKey,
    fileName,
    fileSize,
    fileType,
  }: FinalizeUploadedCardArgs) =>
    createCard({
      body: {
        cardType,
        ...(content ? { content } : {}),
        ...(fileEtag ? { fileEtag } : {}),
        ...(additionalMetadata ? { fileFacts: additionalMetadata } : {}),
        fileKey,
        fileName,
        ...(fileSize === undefined ? {} : { fileSize }),
        mimeType: fileType || "application/octet-stream",
      },
    }).pipe(
      Effect.map(({ cardId }) => ({ success: true as const, cardId })),
      Effect.catch(refusal)
    );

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
