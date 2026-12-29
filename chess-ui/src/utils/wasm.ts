import { useState } from "react";

export function useWasmCheck() {
  const [supported] = useState(() =>
    typeof Worker === "function" &&
    typeof WebAssembly === "object" &&
    typeof WebAssembly.validate === "function" &&
    WebAssembly.validate(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))
  );
  return supported;
}
