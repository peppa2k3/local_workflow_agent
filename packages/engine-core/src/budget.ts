import { setTimeout as sleep } from 'node:timers/promises';

// One monotonic budget per step, including authorization, retries and reconciliation.
export class Budget {
  readonly #controller = new AbortController();
  readonly #end: number;
  readonly #timer: NodeJS.Timeout;
  readonly signal: AbortSignal;

  constructor(milliseconds: number, stop?: AbortSignal) {
    this.#end = performance.now() + milliseconds;
    this.#timer = setTimeout(() => this.#controller.abort(), milliseconds);
    this.signal = stop ? AbortSignal.any([this.#controller.signal, stop]) : this.#controller.signal;
  }

  remaining(): number {
    return Math.max(0, Math.ceil(this.#end - performance.now()));
  }

  check(): void {
    if (this.remaining() === 0) this.#controller.abort();
    this.signal.throwIfAborted();
  }

  async call<T>(operation: () => Promise<T>): Promise<T> {
    this.check();
    let abort!: () => void;
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(this.signal.reason);
      this.signal.addEventListener('abort', abort, { once: true });
    });
    try {
      const value = await Promise.race([operation(), interrupted]);
      this.check();
      return value;
    } finally {
      this.signal.removeEventListener('abort', abort);
    }
  }

  async pause(ms: number): Promise<void> {
    await sleep(Math.min(ms, this.remaining()), undefined, { signal: this.signal });
    this.check();
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#controller.abort();
  }
}
