// Wrangler compiles a statically imported .wasm file at build time and hands
// it over as a WebAssembly.Module (workerd forbids runtime code generation).
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
