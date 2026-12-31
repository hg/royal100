export function supportsOfflineGame() {
  return globalThis.crossOriginIsolated &&
    typeof SharedArrayBuffer === "function" &&
    typeof Worker === "function" &&
    typeof WebAssembly === "object";
}
