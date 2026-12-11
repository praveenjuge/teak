import { V1Refusal } from "@/lib/v1Errors";

/** A `/v1` refusal as the app API fails with it, from the answer's body. */
export const refused = ({
  code,
  message,
  ...details
}: {
  code: string;
  message?: string;
  [key: string]: unknown;
}) =>
  new V1Refusal({
    code,
    details,
    message: message ?? code,
    operationId: "test",
    status: 400,
  });
