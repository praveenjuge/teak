import { prepareMarkdown } from "@teak/shared/text/preparedMarkdown";
import type { PreparedText } from "@teak/shared/text/preparedText";
import { requestPreparedText } from "../preparedTextCache";

/** Puts a text in the readers' memory, as the server would have sent it. */
export const seedText = (cacheKey: string, text: PreparedText) =>
  requestPreparedText({
    cacheKey,
    fetchImpl: (() =>
      Promise.resolve(Response.json(text))) as unknown as typeof fetch,
    fileUrl: `https://files.test/${encodeURIComponent(cacheKey)}`,
    view: { kind: text.kind },
  } as Parameters<typeof requestPreparedText>[0]);

export const seedMarkdown = (cacheKey: string, markdown: string) =>
  seedText(cacheKey, prepareMarkdown(markdown));
