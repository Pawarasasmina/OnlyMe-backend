import assert from 'node:assert/strict';
import test from 'node:test';
import DAWindow from '../models/DAWindow.js';
import Message from '../models/Message.js';
import { directAccessWaitingFilter } from '../services/directAccessWaiting.js';
import { listDirectAccessWindows } from './directAccessController.js';

test('waiting query selects the creator, open paid/included windows, no reply and future expiry', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  assert.deepEqual(directAccessWaitingFilter('creator', now), {
    creator: 'creator', status: 'OPEN', settlementStatus: { $in: ['HELD', 'INCLUDED'] },
    expiresAt: { $gt: now }, firstCreatorReplyAt: null, answeredAt: null, refundedAt: null,
  });
});

for (const total of [0, 138]) test(`waiting total ${total} is independent of the capped inbox page`, async t => {
  let counted, limit, body;
  const chain = { sort() { return this; }, limit(value) { limit = value; return this; }, populate() { return this; }, lean: async () => [] };
  t.mock.method(DAWindow, 'find', () => chain);
  t.mock.method(DAWindow, 'countDocuments', async filter => { counted = filter; return total; });
  t.mock.method(Message, 'find', () => ({ sort() { return this; }, select() { return this; }, lean: async () => [] }));
  const res = { status(value) { assert.equal(value, 200); return this; }, json(value) { body = value; return this; } };
  await listDirectAccessWindows({ user: { _id: 'creator' }, query: { limit: 100 } }, res, error => { throw error; });
  assert.equal(limit, 100);
  assert.equal(counted.creator, 'creator');
  assert.ok(counted.expiresAt.$gt instanceof Date);
  assert.equal(body.data.waitingCount, total);
  assert.deepEqual(body.data.windows, []);
});
