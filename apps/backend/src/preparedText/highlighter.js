import css from "highlight.js/lib/languages/css";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import { createLowlight } from "lowlight";

// Plain JavaScript with its own types (highlighter.d.ts): highlight.js's
// types bring in the DOM's, which replace the Workers types everywhere.
const lowlight = createLowlight({
  css,
  javascript,
  json,
  markdown,
  typescript,
  xml,
});

export const highlight = (grammar, code) =>
  lowlight.highlight(grammar, code).children;
