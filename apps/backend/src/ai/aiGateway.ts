/**
 * AI Gateway rejects streamed bodies ("AI Gateway does not support
 * ReadableStreams yet"), and Whisper streams the audio, so transcription
 * calls Workers AI directly.
 */

export interface WorkersAiRunOptions {
  gateway: {
    collectLog: false;
    id: string;
    metadata?: Record<string, string>;
    retries?: {
      backoff: "exponential";
      maxAttempts: 2 | 3 | 4 | 5;
      retryDelayMs: number;
    };
    skipCache: true;
  };
}

export interface WorkersAiBinding {
  run: (
    model: string,
    args: Record<string, unknown>,
    options?: WorkersAiRunOptions
  ) => Promise<unknown>;
  /** Missing on the local stack's fake. */
  toMarkdown?: (
    file: MarkdownDocument,
    options?: ConversionRequestOptions
  ) => Promise<ConversionResponse>;
}

export interface AiGatewayEnv {
  AI_GATEWAY_ID?: string;
}

const RETRY_BASE_DELAY_MS = 250;

/**
 * Sends a Workers AI call through the AI Gateway when one is set, tagged
 * with `metadata` (the call's function, and the user and card it is for). `retries`
 * more tries (at most 4) are the gateway's own, with exponential backoff from
 * a quarter second; without a gateway the call is tried once.
 */
export const aiRunOptions = (
  env: AiGatewayEnv,
  retries = 0,
  metadata?: Record<string, string>
): WorkersAiRunOptions | undefined => {
  const id = env.AI_GATEWAY_ID?.trim();
  if (!id) {
    return;
  }
  const maxAttempts = Math.min(Math.max(retries, 0) + 1, 5);
  return {
    gateway: {
      collectLog: false,
      id,
      skipCache: true,
      ...(metadata ? { metadata } : {}),
      ...(maxAttempts > 1
        ? {
            retries: {
              backoff: "exponential",
              maxAttempts: maxAttempts as 2 | 3 | 4 | 5,
              retryDelayMs: RETRY_BASE_DELAY_MS,
            },
          }
        : {}),
    },
  };
};
