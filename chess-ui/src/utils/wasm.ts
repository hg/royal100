import { useState } from "react";

export function useWasmCheck() {
  const [supported] = useState(() =>
    globalThis.crossOriginIsolated &&
    typeof SharedArrayBuffer === "function" &&
    typeof Worker === "function" &&
    typeof WebAssembly === "object"
  );
  return supported;
}
