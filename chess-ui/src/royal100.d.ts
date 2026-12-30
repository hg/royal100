declare function Royal100(options?: {
  threads?: number;
  locateFile?: (file: string) => string;
}): Promise<RoyalEngine>;

declare type MessageListener = (line: string) => void;

declare interface RoyalEngine {
  readonly maxThreads: number;
  addMessageListener(listener: MessageListener): void;
  removeMessageListener(listener: MessageListener): void;
  terminate(): void;
  postMessage(message: string): void;
}
