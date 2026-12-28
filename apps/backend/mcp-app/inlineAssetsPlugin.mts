import type { Plugin } from "vite";

const escapeForPattern = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Puts the build's one script and stylesheet inside its HTML page. */
export const inlineAssetsPlugin = (): Plugin => ({
  name: "teak:inline-assets",
  enforce: "post",
  config: () => ({
    build: {
      assetsInlineLimit: () => true,
      cssCodeSplit: false,
      modulePreload: false,
    },
  }),
  generateBundle(_, bundle) {
    const page = Object.values(bundle).find(({ fileName }) =>
      fileName.endsWith(".html")
    );
    if (page?.type !== "asset") {
      return this.error("The build wrote no HTML page.");
    }
    let html = String(page.source);
    for (const [name, output] of Object.entries(bundle)) {
      if (output === page) {
        continue;
      }
      const file = escapeForPattern(name);
      const [tag, inlined] =
        output.type === "chunk"
          ? [
              `<script[^>]*src="[^"]*${file}"[^>]*></script>`,
              `<script type="module">${output.code.replaceAll("</script", "<\\/script")}</script>`,
            ]
          : [
              `<link[^>]*href="[^"]*${file}"[^>]*>`,
              `<style>${output.source}</style>`,
            ];
      const next = html.replace(new RegExp(tag), () => inlined);
      if (next === html) {
        // A file nothing on the page links to would be lost.
        return this.error(`${name} has no tag in the page to inline it at.`);
      }
      html = next;
      delete bundle[name];
    }
    page.source = html;
  },
});
