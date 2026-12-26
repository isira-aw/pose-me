import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flushSaleQueue, mergeReturnLines, QueueEntry, QueueStore, retryQueued } from '../index';

test('repeated return lines are added together', () => {
  assert.deepEqual(mergeReturnLines([{ saleLineId: 'A', qty: 2 }, { saleLineId: 'a', qty: 2 }]), [{ saleLineId: 'a', qty: 4, restock: true }]);
  assert.equal(mergeReturnLines([{ saleLineId: 'a', qty: 1 }, { saleLineId: 'a', qty: 1, restock: false }]).length, 2);
});

function memory(ids: string[]) {
  let items: QueueEntry[] = ids.map((id) => ({ body: { id }, attempts: 0 }));
  const store: QueueStore<QueueEntry> = {
    read: async () => [...items],
    update: async (change) => {
      items = change(items);
    },
  };
  return { store, items: () => items, ids: () => items.map((x) => x.body.id) };
}
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

test('a sale added while the queue is sending is kept', async () => {
  const q = memory(['1']);
  await flushSaleQueue(q.store, () => q.store.update((items) => [...items, { body: { id: '2' }, attempts: 0 }]));
  assert.deepEqual(q.ids(), ['2']);
});

test('expired login keeps sales queued and stops the round', async () => {
  const q = memory(['1', '2']);
  let calls = 0;
  await flushSaleQueue(q.store, async () => {
    calls++;
    throw httpError(401);
  });
  assert.equal(calls, 1);
  assert.deepEqual(q.ids(), ['1', '2']);
  assert.equal(q.items()[0].rejected, undefined);
});

test('a refused sale does not block the others and can be retried', async () => {
  const q = memory(['1', '2']);
  await flushSaleQueue(q.store, async (it) => {
    if (it.body.id === '1') throw httpError(422);
  });
  assert.deepEqual(q.ids(), ['1']);
  assert.ok(q.items()[0].rejected);
  await q.store.update((items) => retryQueued(items, '1'));
  await flushSaleQueue(q.store, async () => {});
  assert.deepEqual(q.ids(), []);
});

test('server errors and no network never mark a sale refused', async () => {
  for (const err of [httpError(403), httpError(500), new Error('offline')]) {
    const q = memory(['1']);
    await flushSaleQueue(q.store, async () => {
      throw err;
    });
    assert.deepEqual(q.ids(), ['1']);
    assert.equal(q.items()[0].rejected, undefined);
  }
});
