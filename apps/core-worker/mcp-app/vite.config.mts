import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { messagesPlugin } from "./messagesPlugin.mts";

// One self-contained HTML file: MCP Apps hosts render the view from the
// resource's text, so scripts and styles are inlined. The Worker serves the
// file from its static assets (`ASSETS`), which only it can read.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  build: {
    outDir: "../assets/mcp-app",
    emptyOutDir: true,
    reportCompressedSize: false,
  },
  logLevel: "warn",
  plugins: [messagesPlugin(), viteSingleFile()],
  resolve: {
    alias: {
      // The messages are already compiled (messagesPlugin).
      "use-intl/format-message": "use-intl/format-message/format-only",
    },
  },
});
