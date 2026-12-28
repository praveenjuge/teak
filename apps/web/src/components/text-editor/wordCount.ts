import type { TeakTranslator } from "@teak/shared/i18n";
import { markdownToPlainText } from "@teak/shared/text/markdownPlainText";

const segmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "word" })
    : null;

const JOINER = /^[-\u2010\u2011_./@+'\u2019]+$/u;

export function countWords(markdown: string): number {
  const text = markdownToPlainText(markdown, {
    maxLength: Number.POSITIVE_INFINITY,
  });
  if (!text.trim()) {
    return 0;
  }
  if (!segmenter) {
    return text.split(/\s+/).filter(Boolean).length;
  }
  let count = 0;
  let joinable = false;
  let afterJoiner = false;
  for (const segment of segmenter.segment(text)) {
    if (segment.isWordLike) {
      if (!(joinable && afterJoiner)) {
        count += 1;
      }
      joinable = true;
      afterJoiner = false;
    } else if (joinable && !afterJoiner && JOINER.test(segment.segment)) {
      afterJoiner = true;
    } else {
      joinable = false;
      afterJoiner = false;
    }
  }
  return count;
}

export const formatWordCount = (
  count: number,
  t: TeakTranslator<"textEditor">
) => t("focus.wordCount", { count });
