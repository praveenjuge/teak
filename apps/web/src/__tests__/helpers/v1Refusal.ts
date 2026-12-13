import { V1Refusal } from "@/lib/v1Errors";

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
