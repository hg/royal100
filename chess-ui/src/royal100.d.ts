declare type WasmMode = "auto" | "single" | "threaded";
declare function Royal100(options?: {
  mode?: WasmMode;
  threads?: number;
  locateFile?: (file: string) => string;
}): Promise<RoyalEngine>;

interface Window {
  __ROYAL100_WASM_MODE?: WasmMode;
}

declare type MessageListener = (line: string) => void;

declare interface RoyalEngine {
  readonly mode: Exclude<WasmMode, "auto">;
  readonly maxThreads: number;
  addMessageListener(listener: MessageListener): void;
  removeMessageListener(listener: MessageListener): void;
  terminate(): void;
  postMessage(message: string): void;
}
