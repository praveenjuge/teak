import { buildFileSigningPayload } from "@teak/shared/files/storage";
import { Effect } from "effect";
import { nowInSeconds, type SignatureCheck, signatureCheck } from "./protocol";

export interface SignedFileRequestParams {
  cd?: string | null | undefined;
  ct?: string | null | undefined;
  exp: string | null | undefined;
  key: string;
  sig: string | null | undefined;
}

/** A signed file link: no upper bound on its expiry, unlike requests. */
export const signedFileCheck = (
  secret: string,
  { key, exp, sig, ct, cd }: SignedFileRequestParams,
  nowSeconds = nowInSeconds()
): Effect.Effect<SignatureCheck> =>
  signatureCheck(
    secret,
    {
      expiresAt: key ? exp : null,
      maxTtlSeconds: null,
      payload: (expiresAt) =>
        buildFileSigningPayload({
          key,
          exp: expiresAt,
          contentType: ct ?? "",
          contentDisposition: cd ?? "",
        }),
      signature: sig,
    },
    nowSeconds
  );

export const verifySignedFileRequest = (
  ...args: Parameters<typeof signedFileCheck>
) => Effect.runPromise(signedFileCheck(...args));
