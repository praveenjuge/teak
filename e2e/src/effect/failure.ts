/**
 * A spec's typed failure as the Error the runner reports: a refused call
 * names its status and body, which a tagged error's message leaves out.
 */
export const specFailure = (error: unknown): unknown => {
  if (error instanceof Error && error.message) {
    return error;
  }
  const tagged = error as {
    _tag?: string;
    message?: string;
    status?: number;
    text?: string;
  };
  if (tagged._tag === "V1Refused") {
    return new Error(
      `/v1 refused the call: ${tagged.status} ${tagged.text?.slice(0, 1000)}`,
      { cause: error }
    );
  }
  return new Error(
    `${tagged._tag ?? "Failure"}: ${tagged.message || JSON.stringify(error)}`,
    { cause: error }
  );
};
