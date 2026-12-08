import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// One self-contained HTML file: MCP Apps hosts render the view from the
// resource's text, so scripts and styles are inlined. Preact stands in for
// React to keep the file small; tests render with React itself. The Worker
// serves the file from its static assets (`ASSETS`), which only it can read.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  build: {
    outDir: "../assets/mcp-app",
    emptyOutDir: true,
    reportCompressedSize: false,
  },
  esbuild: { jsx: "automatic" },
  logLevel: "warn",
  plugins: [viteSingleFile()],
  resolve: {
    alias: {
      react: "preact/compat",
      "react-dom/client": "preact/compat/client",
      "react-dom": "preact/compat",
      "react/jsx-runtime": "preact/jsx-runtime",
    },
  },
});
