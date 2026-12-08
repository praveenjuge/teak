import { buildFileSigningPayload } from "@teak/shared/files/storage";
import { nowInSeconds, type SignatureCheck, verifySignature } from "./protocol";

export interface SignedFileRequestParams {
  cd?: string | null | undefined;
  ct?: string | null | undefined;
  exp: string | null | undefined;
  key: string;
  sig: string | null | undefined;
}

/** A signed file link: no upper bound on its expiry, unlike requests. */
export const verifySignedFileRequest = (
  secret: string,
  { key, exp, sig, ct, cd }: SignedFileRequestParams,
  nowSeconds = nowInSeconds()
): Promise<SignatureCheck> =>
  verifySignature(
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
