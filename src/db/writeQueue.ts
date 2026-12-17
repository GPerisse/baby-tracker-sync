export type WriteListener = (dataVersion: number) => void;

export class WriteQueue {
  private tail: Promise<void> = Promise.resolve();
  private dataVersion = 0;
  private listeners = new Set<WriteListener>();

  getVersion(): number {
    return this.dataVersion;
  }

  subscribe(listener: WriteListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  notifyChange(): void {
    this.dataVersion += 1;
    for (const listener of this.listeners) {
      listener(this.dataVersion);
    }
  }

  enqueue<T>(task: () => Promise<T>, options?: { notify?: boolean }): Promise<T> {
    const shouldNotify = options?.notify ?? true;
    const run = async (): Promise<T> => {
      const result = await task();
      if (shouldNotify) {
        this.notifyChange();
      }
      return result;
    };

    const next = this.tail.then(run, run);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}
