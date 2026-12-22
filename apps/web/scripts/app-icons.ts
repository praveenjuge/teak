// Draws the installed web app's icons from public/app/icon.svg into public/app/icons.
// Run after the logo changes: bun --no-env-file run apps/web/scripts/app-icons.ts
// `any` icons keep the logo large; `maskable` ones keep it inside the 80% safe
// zone, since Android crops them to a circle or squircle.
import { fileURLToPath } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { Console, Effect, FileSystem, Path } from "effect";
import { runScript } from "../../../scripts/lib/runtime.ts";

const icons = [
  { name: "icon-192.png", size: 192, logoShare: 0.78 },
  { name: "icon-512.png", size: 512, logoShare: 0.78 },
  { name: "maskable-192.png", size: 192, logoShare: 0.6 },
  { name: "maskable-512.png", size: 512, logoShare: 0.6 },
];

const drawIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const appFiles = path.resolve(import.meta.dirname, "../public/app");
  const out = path.join(appFiles, "icons");

  const logo = yield* fs.readFile(path.join(appFiles, "icon.svg"));
  const wasm = yield* fs.readFile(
    fileURLToPath(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm"))
  );
  yield* Effect.tryPromise(() => initWasm(wasm));
  yield* fs.makeDirectory(out, { recursive: true });

  const logoHref = `data:image/svg+xml;base64,${Buffer.from(logo).toString("base64")}`;
  yield* Effect.forEach(
    icons,
    ({ name, size, logoShare }) => {
      const logoSize = Math.round(size * logoShare);
      const offset = (size - logoSize) / 2;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="#ffffff"/><image href="${logoHref}" x="${offset}" y="${offset}" width="${logoSize}" height="${logoSize}"/></svg>`;
      return Effect.try(() => new Resvg(svg).render().asPng()).pipe(
        Effect.flatMap((png) => fs.writeFile(path.join(out, name), png)),
        Effect.andThen(Console.log(`Wrote public/app/icons/${name}`))
      );
    },
    { discard: true }
  );
});

if (import.meta.main) {
  runScript(drawIcons);
}
