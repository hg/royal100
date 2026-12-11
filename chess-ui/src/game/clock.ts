const updateInterval = 500;

export interface Clocks {
  used: boolean;
  white: Clock;
  black: Clock;
}

export class Clock {
  private readonly listeners = new Set<() => void>();
  private readonly onExpire?: () => void;
  private readonly now: () => number;
  private msec = 0;
  private total = 0;
  private interval?: ReturnType<typeof setInterval>;
  private lastMs?: number;

  constructor(onExpire?: () => void, now = () => performance.now()) {
    this.onExpire = onExpire;
    this.now = now;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private updateClock = () => {
    const now = this.now();
    const remaining = this.remainingAt(now);
    this.lastMs = now;
    this.setInternal(remaining);
    if (this.msec === 0) {
      this.onExpire?.();
    }
  };

  get isActive(): boolean {
    return this.interval !== undefined;
  }

  add(ms: number) {
    const now = this.now();
    const remaining = this.remainingAt(now);
    if (this.isActive) {
      this.lastMs = now;
    }
    this.setInternal(remaining + ms, this.total + ms);
  }

  set(ms: number, total?: number) {
    if (this.isActive) {
      this.lastMs = this.now();
    }
    this.setInternal(ms, total ?? ms);
  }

  private setInternal(ms: number, total = this.total) {
    const remaining = Math.max(0, ms);
    const changed = this.msec !== remaining || this.total !== total;
    this.msec = remaining;
    this.total = total;
    if (remaining === 0) {
      this.clearTimer();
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
    this.lastMs = this.now();
    this.interval = setInterval(this.updateClock, updateInterval);
  }

  stop() {
    if (this.isActive) {
      const remaining = this.remainingMs;
      this.clearTimer();
      this.setInternal(remaining);
    }
  }

  private clearTimer() {
    clearInterval(this.interval);
    this.interval = undefined;
    this.lastMs = undefined;
  }

  private remainingAt(now: number): number {
    return Math.max(0, this.msec - (now - (this.lastMs ?? now)));
  }

  get remainingSecs(): number {
    return this.remainingMs / 1000;
  }

  get remainingMs(): number {
    return this.remainingAt(this.now());
  }

  get totalMs(): number {
    return this.total;
  }

  get remainingPct(): number {
    if (this.total === 0) {
      return 0;
    }
    return Math.round((this.remainingMs / this.total) * 100);
  }
}
