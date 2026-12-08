// Draws the installed web app's icons from public/icon.svg into public/icons.
// Run after the logo changes: bun --no-env-file run apps/web/scripts/app-icons.ts
// `any` icons keep the logo large; `maskable` ones keep it inside the 80% safe
// zone, since Android crops them to a circle or squircle.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";

const web = new URL("../", import.meta.url);
const logo = await readFile(new URL("public/icon.svg", web));
const out = new URL("public/icons/", web);

const icons = [
  { name: "icon-192.png", size: 192, logoShare: 0.78 },
  { name: "icon-512.png", size: 512, logoShare: 0.78 },
  { name: "maskable-192.png", size: 192, logoShare: 0.6 },
  { name: "maskable-512.png", size: 512, logoShare: 0.6 },
];

await initWasm(
  await readFile(
    fileURLToPath(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm"))
  )
);
await mkdir(out, { recursive: true });
const logoHref = `data:image/svg+xml;base64,${logo.toString("base64")}`;
for (const { name, size, logoShare } of icons) {
  const logoSize = Math.round(size * logoShare);
  const offset = (size - logoSize) / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="#ffffff"/><image href="${logoHref}" x="${offset}" y="${offset}" width="${logoSize}" height="${logoSize}"/></svg>`;
  const png = new Resvg(svg).render().asPng();
  await writeFile(new URL(name, out), png);
  console.log(`Wrote public/icons/${name}`);
}
