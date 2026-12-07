import assert from 'node:assert/strict';
import test from 'node:test';
import Publication from '../models/Publication.js';
import PremiumMembership from '../models/PremiumMembership.js';
import UserBlock from '../models/UserBlock.js';
import Message from '../models/Message.js';
import Conversation from '../models/Conversation.js';
import OrbitSignal from '../models/OrbitSignal.js';
import { requireWorldStory, replyWorldStory, seeWorldStory } from './worldStoryController.js';

const worldId = '507f1f77bcf86cd799439011', creatorId = '507f1f77bcf86cd799439012', viewerId = '507f1f77bcf86cd799439013';
const story = { id: 'story-block', type: 'IMAGE', metadata: { storyPreview: true, caption: 'A private moment' }, media: { secureUrl: '/private.jpg' } };
const world = () => ({ _id: worldId, creator: { _id: creatorId, status: 'active' }, publishedSnapshot: { chapters: [{ blocks: [story] }] } });
const request = () => ({ params: { id: worldId, blockId: story.id }, user: { _id: viewerId, name: 'Viewer' }, body: { body: 'Private hello', clientMessageId: 'reply-command' } });
function setup(t, publication = world()) {
  t.mock.method(Publication, 'findOne', () => ({ select() { return this; }, populate() { return this; }, lean: async () => publication }));
  t.mock.method(PremiumMembership, 'exists', async filter => { assert.deepEqual(filter.status.$in, ['ACTIVE', 'CANCEL_AT_PERIOD_END']); assert.ok(filter.currentPeriodEnd.$gt instanceof Date); assert.equal(filter.premiumPublication, worldId); assert.equal(filter.user, viewerId); return true; });
  t.mock.method(UserBlock, 'exists', async () => false);
}
async function invoke(handler, req) { let status, payload, error; await handler(req, { status(value) { status = value; return this; }, json(value) { payload = value; } }, value => { error = value; }); return { status, payload, error }; }
test('World story interactions require an active membership and respect blocks', async t => {
  setup(t);
  t.mock.method(PremiumMembership, 'exists', async () => false);
  await assert.rejects(requireWorldStory(request()), error => error.statusCode === 403);
  t.mock.method(PremiumMembership, 'exists', async () => true);
  t.mock.method(UserBlock, 'exists', async () => true);
  await assert.rejects(requireWorldStory(request()), error => error.statusCode === 404);
});
test('ordinary chapter media and unreleased chapters cannot be used as World stories', async t => {
  const publication = world(); setup(t, publication);
  publication.publishedSnapshot.chapters[0].blocks = [{ ...story, metadata: {} }];
  await assert.rejects(requireWorldStory(request()), error => error.statusCode === 404);
  publication.publishedSnapshot.chapters[0] = { releaseMode: 'SCHEDULED', releaseAt: '2099-01-01', blocks: [story] };
  await assert.rejects(requireWorldStory(request()), error => error.statusCode === 404);
});
test('private replies preserve World story context, and retries cannot create duplicate messages', async t => {
  setup(t); let saved;
  t.mock.method(Message, 'findOne', async () => saved);
  const writes = t.mock.method(Message, 'create', async value => (saved = { ...value, _id: 'message', createdAt: new Date() }));
  t.mock.method(Conversation, 'findOneAndUpdate', async () => ({ status: 'ACTIVE' }));
  const req = request();
  assert.equal((await invoke(replyWorldStory, req)).status, 201);
  assert.equal(saved.recipient, creatorId);
  assert.equal(saved.storyReply.worldPublication, worldId);
  assert.equal(saved.storyReply.worldBlockId, story.id);
  assert.equal(saved.body, 'Private hello');
  assert.equal((await invoke(replyWorldStory, req)).status, 200);
  assert.equal(writes.mock.callCount(), 1);
  req.body.body = 'Different reply';
  assert.equal((await invoke(replyWorldStory, req)).error.statusCode, 409);
});
test('eye action creates the normal I see you signal for the World creator', async t => {
  setup(t); let target;
  t.mock.method(OrbitSignal, 'findOneAndUpdate', async filter => { target = filter; return { _id: 'signal' }; });
  assert.equal((await invoke(seeWorldStory, request())).status, 201);
  assert.equal(target.sender, viewerId); assert.equal(target.targetUser, creatorId); assert.equal(target.type, 'SEE_YOU');
});
test('disabled replies and empty text are rejected before writing a message', async t => {
  const publication = world(); setup(t, publication);
  const req = request(); req.body.body = '   ';
  assert.equal((await invoke(replyWorldStory, req)).error.statusCode, 400);
  publication.publishedSnapshot.chapters[0].blocks = [{ ...story, metadata: { ...story.metadata, allowReplies: false } }];
  req.body.body = 'Hello';
  assert.equal((await invoke(replyWorldStory, req)).error.statusCode, 403);
});
