import { formatTime } from "../utils/time";

const updateInterval = 500;

export class Clock {
  private readonly listeners = new Set<() => void>();
  private msec = 0;
  private total = 0;
  private interval?: ReturnType<typeof setInterval>;
  private lastMs?: number;

  constructor(private readonly onExpire?: () => void) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private updateClock = () => {
    const now = performance.now();
    const passedMs = now - (this.lastMs ?? now);
    this.lastMs = now;
    this.setInternal(this.msec - passedMs);
    if (this.msec === 0) {
      this.onExpire?.();
    }
  };

  get isActive(): boolean {
    return this.interval !== undefined;
  }

  add(ms: number) {
    this.setInternal(this.msec + ms, this.total + ms);
  }

  set(ms: number, total?: number) {
    this.setInternal(ms, total ?? ms);
  }

  private setInternal(ms: number, total = this.total) {
    const remaining = Math.max(0, ms);
    const changed = this.msec !== remaining || this.total !== total;
    this.msec = remaining;
    this.total = total;
    if (remaining === 0) {
      this.stop();
    }
    if (changed) {
      for (const listener of this.listeners) {
        listener();
      }
    }
  }

  continue() {
    if (this.isActive) {
      return;
    }
    if (this.msec === 0) {
      this.onExpire?.();
      return;
    }
    this.lastMs = performance.now();
    this.interval = setInterval(this.updateClock, updateInterval);
  }

  stop() {
    if (this.interval !== undefined) {
      clearInterval(this.interval);
      this.lastMs = undefined;
      this.interval = undefined;
    }
  }

  get remainingSecs(): number {
    return this.remainingMs / 1000;
  }

  get remainingMs(): number {
    return this.msec;
  }

  get totalMs(): number {
    return this.total;
  }

  get remainingPct(): number {
    if (this.total === 0) {
      return 0;
    }
    return Math.round((this.msec / this.total) * 100);
  }

  get remaining(): string {
    return formatTime(this.remainingMs);
  }
}
