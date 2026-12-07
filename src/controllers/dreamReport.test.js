import assert from 'node:assert/strict';
import test from 'node:test';
import Dream from '../models/Dream.js';
import MessageReport from '../models/MessageReport.js';
import { reportDream } from './dreamController.js';

const dream = { _id: '507f1f77bcf86cd799439011', creator: '507f1f77bcf86cd799439012', title: 'Learn surfing', reason: 'Make a guide', photo: { url: '/surf.jpg' } };
async function invoke(body = { reason: 'SPAM' }, userId = '507f1f77bcf86cd799439013') {
  let payload, status, error;
  await reportDream({ params: { id: dream._id }, body, user: { _id: userId } }, { status(value) { status = value; return this; }, json(value) { payload = value; } }, value => { error = value; });
  return { payload, status, error };
}
test('Dream reports preserve evidence in the universal moderation queue', async t => {
  t.mock.method(Dream, 'findOne', () => ({ lean: async () => dream }));
  t.mock.method(MessageReport, 'findOne', async () => null);
  let saved;
  t.mock.method(MessageReport, 'create', async value => { saved = value; return { _id: 'report', status: 'RECEIVED' }; });
  const result = await invoke();
  assert.equal(result.error, undefined);
  assert.equal(result.status, 201);
  assert.equal(saved.reportedUser, dream.creator);
  assert.equal(saved.snapshot.dreamId, dream._id);
  assert.equal(saved.snapshot.title, dream.title);
  assert.deepEqual(saved.snapshot.photo, dream.photo);
  assert.equal(saved.reason, 'SPAM');
});
test('retrying a Dream report returns the existing report', async t => {
  t.mock.method(Dream, 'findOne', () => ({ lean: async () => dream }));
  t.mock.method(MessageReport, 'findOne', async () => ({ _id: 'existing', status: 'REVIEWING' }));
  const create = t.mock.method(MessageReport, 'create', async () => { throw Error('duplicate'); });
  assert.equal((await invoke()).status, 200);
  assert.equal(create.mock.callCount(), 0);
});
test('invalid reasons, own Dreams and unavailable Dreams cannot be reported', async t => {
  const lookup = t.mock.method(Dream, 'findOne', () => ({ lean: async () => dream }));
  const create = t.mock.method(MessageReport, 'create', async () => { throw Error('unexpected write'); });
  assert.equal((await invoke({ reason: 'INVALID' })).error.statusCode, 400);
  assert.equal((await invoke({ reason: 'SPAM' }, dream.creator)).error.statusCode, 400);
  lookup.mock.mockImplementation(() => ({ lean: async () => null }));
  assert.equal((await invoke()).error.statusCode, 404);
  assert.equal(create.mock.callCount(), 0);
});
