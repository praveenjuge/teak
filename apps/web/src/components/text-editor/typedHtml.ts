import { Marked, type Token, type Tokens } from "marked";
import { escapeOutsideCodeSpans } from "./typedHtmlSpans";

const lexer = new Marked({ gfm: true });

function holdsCodeBlock(token: Token): boolean {
  let found = token.type === "code";
  void lexer.walkTokens([token], (child) => {
    found ||= child.type === "code";
  });
  return found;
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
  const blocks = lexer.lexer(source);
  if (blocks.map((block) => block.raw).join("") !== source) {
    return escapeOutsideCodeSpans(source);
  }
  return blocks.map(escapeBlock).join("");
}
