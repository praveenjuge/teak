// `import x from "*.wasm" with { type: "file" }`: Bun gives the file's path,
// and `bun build --compile` embeds the file in the binary at that path.
declare module "*.wasm" {
  const path: string;
  export default path;
}
