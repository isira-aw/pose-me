/** Sending of sales a till saved while it could not reach the server. */

export interface QueueEntry {
  body: { id: string };
  attempts: number;
  /** The server refused the sale; a person has to look at it. */
  rejected?: string;
  /** Why the last try failed, when it will be tried again. */
  lastError?: string;
}

export interface QueueStore<T extends QueueEntry> {
  read(): Promise<T[]>;
  /** Must read, change and write in one step. */
  update(change: (items: T[]) => T[]): Promise<void>;
}

/** Refusals that sending the same sale again cannot fix. */
const PERMANENT = [400, 404, 409, 422];

/**
 * Sends waiting sales, oldest first. `send` throws an error with a `status`
 * when the server answered, and without one when it could not be reached.
 * Only the entry just sent is changed, so a sale added while this runs stays.
 */
export async function flushSaleQueue<T extends QueueEntry>(store: QueueStore<T>, send: (item: T) => Promise<unknown>): Promise<void> {
  for (const it of await store.read()) {
    if (it.rejected) continue;
    const id = it.body.id;
    try {
      await send(it);
      await store.update((items) => items.filter((x) => x.body.id !== id));
    } catch (e) {
      const { status, message } = e as { status?: number; message: string };
      if (status === undefined) return;
      const failed = PERMANENT.includes(status) ? { rejected: message } : { lastError: message };
      await store.update((items) => items.map((x) => (x.body.id === id ? { ...x, attempts: x.attempts + 1, ...failed } : x)));
      // Login expired or too many requests: the rest would fail the same way.
      if (status === 401 || status === 429) return;
    }
  }
}

/** Puts a refused sale back in line to be sent. */
export function retryQueued<T extends QueueEntry>(items: T[], id: string): T[] {
  return items.map((x) => (x.body.id === id ? { ...x, rejected: undefined, lastError: undefined } : x));
}
