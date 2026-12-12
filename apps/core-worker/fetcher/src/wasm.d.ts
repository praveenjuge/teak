/** A module imported `with { type: "file" }`: its path, in the compiled binary's file system. */
declare module "*.wasm" {
  const path: string;
  export default path;
}
