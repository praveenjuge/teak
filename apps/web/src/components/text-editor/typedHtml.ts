import {
  lexMarkdown,
  type Token,
  type Tokens,
} from "@teak/shared/text/markdownTokens";
import { escapeOutsideCodeSpans } from "./typedHtmlSpans";

function holdsCodeBlock(token: Token): boolean {
  const { items = [], tokens = [] } = token as Partial<Tokens.List> & {
    tokens?: Token[];
  };
  return token.type === "code" || [...items, ...tokens].some(holdsCodeBlock);
}

function escapeBlock(block: Token): string {
  if (!holdsCodeBlock(block)) {
    return escapeOutsideCodeSpans(block.raw);
  }
  if (block.type === "list") {
    const { items } = block as Tokens.List;
    const itemsRaw = items.map((item) => item.raw).join("");
    if (block.raw.startsWith(itemsRaw)) {
      return items.map(escapeBlock).join("") + block.raw.slice(itemsRaw.length);
    }
  }
  return block.raw;
}

export function escapeTypedHtml(source: string): string {
  if (!source.includes("<")) {
    return source;
  }
  const blocks = lexMarkdown(source);
  if (blocks.map((block) => block.raw).join("") !== source) {
    return escapeOutsideCodeSpans(source);
  }
  return blocks.map(escapeBlock).join("");
}
