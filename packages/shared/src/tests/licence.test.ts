import { test } from 'node:test';
import assert from 'node:assert/strict';
import { branchLimit, cloudAllowed, isExpired, isLicence, Licence, replaceRefusal } from '../licence';

const online: Licence = { type: 'licence', shopId: 's1', shopName: 'A', edition: 'online', branches: 3, expires: '2027-01-31', issuedAt: '2026-02-01T00:00:00Z' };
const offline: Licence = { ...online, edition: 'offline', expires: null, issuedAt: '2026-06-01T00:00:00Z' };

test('expiry is after the last day, and only stops cloud features', () => {
  assert.equal(isExpired('2027-01-31', new Date('2027-01-31T23:00:00Z')), false);
  assert.equal(isExpired('2027-01-31', new Date('2027-02-01T00:00:00Z')), true);
  assert.equal(cloudAllowed(online, new Date('2027-01-01')), true);
  assert.equal(cloudAllowed(online, new Date('2027-03-01')), false);
  assert.equal(cloudAllowed(offline, new Date('2027-01-01')), false);
});

test('branch limit', () => {
  assert.equal(branchLimit(null), 1);
  assert.equal(branchLimit(online), 3);
  assert.equal(branchLimit({ ...offline, branches: 9 }), 1);
});

test('a licence cannot be swapped, rolled back or moved online again', () => {
  assert.equal(replaceRefusal(null, online), null);
  assert.equal(replaceRefusal(online, offline), null);
  assert.match(replaceRefusal(online, { ...online, shopId: 's2' })!, /another shop/);
  assert.match(replaceRefusal(offline, { ...online, issuedAt: '2026-09-01T00:00:00Z' })!, /offline/);
  assert.match(replaceRefusal(online, { ...online, issuedAt: '2026-01-01T00:00:00Z' })!, /older/);
});

test('incomplete licences are rejected', () => {
  assert.equal(isLicence(online), true);
  assert.equal(isLicence({ ...online, branches: 0 }), false);
  assert.equal(isLicence({ ...online, shopName: ' ' }), false);
  assert.equal(isLicence({ ...online, expires: 'never' }), false);
});
