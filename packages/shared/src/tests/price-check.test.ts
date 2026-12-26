import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSaleLine, ListedProduct } from '../index';

const soap: ListedProduct = { sellPrice: 100, taxRate: 18, openPrice: false, packs: [{ packQty: 12, packPrice: 1100 }] };
const line = (unitPrice: number, originalPrice = unitPrice, taxRate = 18) => ({ unitPrice, originalPrice, taxRate });

test('list and pack prices pass', () => {
  for (const l of [line(100), line(91.67)]) assert.deepEqual(checkSaleLine(l, soap), { needsApproval: false, stalePrice: false, wrongTax: false });
});

test('a made-up price is caught with or without originalPrice', () => {
  assert.ok(checkSaleLine(line(1), soap).stalePrice);
  assert.ok(checkSaleLine({ unitPrice: 1, taxRate: 18 }, soap).stalePrice);
  assert.ok(checkSaleLine(line(1, 100), soap).needsApproval);
});

test('tax rate must match, open price items take any price', () => {
  assert.ok(checkSaleLine(line(100, 100, 0), soap).wrongTax);
  assert.equal(checkSaleLine(line(7), { ...soap, openPrice: true }).stalePrice, false);
});
