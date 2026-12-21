/**
 * Database writes that no request waits for: audit rows and lastUsedAt.
 * Their failures are dropped. The owner waits for them before it gives its
 * connection back, because the embedded engine must not be closed under a
 * write that is still in flight.
 */
export class DetachedWrites {
  private readonly open = new Set<Promise<void>>();
  private readonly busy = new Set<string>();
  private readonly next = new Map<string, () => Promise<unknown>>();

  /** Tracks a write that has been started. */
  run(write: Promise<unknown>): void {
    const tracked: Promise<void> = write.then(
      () => {},
      () => {},
    ).finally(() => {
      this.open.delete(tracked);
    });
    this.open.add(tracked);
  }

  /**
   * At most one write per key is in flight. A write that arrives meanwhile
   * waits, and a newer one takes its place, so the last value is the one stored.
   */
  latest(key: string, write: () => Promise<unknown>): void {
    this.next.set(key, write);
    if (this.busy.has(key)) return;
    this.busy.add(key);
    this.run(this.drain(key));
  }

  private async drain(key: string): Promise<void> {
    for (let write = this.next.get(key); write; write = this.next.get(key)) {
      this.next.delete(key);
      await write().catch(() => {});
    }
    // No await between the last look at the queue and this line.
    this.busy.delete(key);
  }

  /** Resolves when no write is in flight, or after `limitMs` at the latest. */
  async settled(limitMs: number): Promise<void> {
    const deadline = Date.now() + limitMs;
    while (this.open.size > 0) {
      const left = deadline - Date.now();
      if (left <= 0) return;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled([...this.open]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, left);
        }),
      ]);
      clearTimeout(timer);
    }
  }
}
