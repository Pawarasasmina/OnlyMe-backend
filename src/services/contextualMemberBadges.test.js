import test from 'node:test';
import assert from 'node:assert/strict';
import User from '../models/User.js';
import FanProfile from '../models/FanProfile.js';
import CreatorProfile from '../models/CreatorProfile.js';
import PremiumMembership from '../models/PremiumMembership.js';
import Publication from '../models/Publication.js';
import FeedPost from '../models/FeedPost.js';
import WallPost from '../models/WallPost.js';
import { attachCommentBadges, sendCommentResponse } from './commentBadgeService.js';
import { attachWorldMemberBadges, sendMessageBadgeResponse } from './worldMemberBadgeService.js';

const A = '507f1f77bcf86cd799439011', B = '507f1f77bcf86cd799439012', C = '507f1f77bcf86cd799439013', fan = '507f1f77bcf86cd799439014';
const query = rows => ({ select() { return this; }, populate() { return this; }, lean: async () => rows });
function setup(t, visibility = 'everyone') {
  t.mock.method(User, 'find', () => query([]));
  t.mock.method(FanProfile, 'find', () => query([{ user: fan, privacySettings: { showMemberBadge: visibility } }]));
  t.mock.method(CreatorProfile, 'find', () => query([]));
  return t.mock.method(PremiumMembership, 'find', filter => {
    assert.ok(filter.creator.$in.length);
    return query([A, B].map((creator, index) => ({ user: fan, creator: { _id: creator, name: index ? 'B' : 'A', status: 'active' }, premiumPublication: `world-${index}`, memberNumber: index ? 23 : 1, status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 86400000) })));
  });
}
const creators = author => author.memberBadges.map(badge => badge.creatorId);
test('mixed-creator posts and nested replies receive only their content creator badge', async t => {
  setup(t);
  const sharedIdentity = { id: fan };
  const data = { items: [
    { author: { id: A }, comments: [{ author: sharedIdentity, replies: [{ author: { id: fan } }] }] },
    { creator: { id: B }, comments: [{ author: sharedIdentity }] },
    { author: { id: C }, comments: [{ author: sharedIdentity }] },
  ] };
  await attachCommentBadges(data, C);
  assert.deepEqual(creators(data.items[0].comments[0].author), [A]);
  assert.deepEqual(creators(data.items[0].comments[0].replies[0].author), [A]);
  assert.deepEqual(creators(data.items[1].comments[0].author), [B]);
  assert.deepEqual(creators(data.items[2].comments[0].author), []);
  assert.notEqual(data.items[0].comments[0].author, data.items[1].comments[0].author);
});
test('Only me remains private to the holder and still filters by content creator', async t => {
  setup(t, 'only_me');
  const data = { creator: { id: A }, comments: [{ author: { id: fan } }] };
  await attachCommentBadges(data, C);
  assert.deepEqual(creators(data.comments[0].author), []);
  await attachCommentBadges(data, fan);
  assert.deepEqual(creators(data.comments[0].author), [A]);
});
test('unknown content context strips stale badges without querying memberships', async t => {
  const reads = setup(t);
  const author = { id: fan, memberBadges: [{ creatorId: A }], memberBadge: { creatorId: B } };
  await attachWorldMemberBadges([author], C);
  assert.deepEqual(author.memberBadges, []);
  assert.equal(author.memberBadgeContextCreatorId, null);
  assert.equal(author.memberBadge, undefined);
  assert.equal(reads.mock.callCount(), 0);
});
for (const [baseUrl, Model, ownerField] of [['/api/publications', Publication, 'creator'], ['/api/posts', FeedPost, 'author'], ['/api/wall', WallPost, 'creator']]) {
  test(`${baseUrl} engagement-only response resolves the real owner, ignoring requested owner IDs`, async t => {
    setup(t);
    t.mock.method(Model, 'findById', () => query({ [ownerField]: A }));
    let result;
    await sendCommentResponse({ req: { user: { _id: C }, params: { id: A }, body: { creatorId: B }, baseUrl, path: `/${A}/comments` }, status() { return this; }, json(value) { result = value; } }, 200, 'Comments', { engagement: { comments: [{ author: { id: fan } }] } });
    assert.deepEqual(creators(result.data.engagement.comments[0].author), [A]);
  });
}
test('Direct Access windows scope the same subscriber independently to each creator', async t => {
  setup(t);
  const sharedIdentity = { id: fan };
  let result;
  await sendMessageBadgeResponse({ req: { user: { _id: C } }, status() { return this; }, json(value) { result = value; } }, 200, 'Windows', { windows: [{ creatorId: A, fan: sharedIdentity }, { creatorId: B, fan: sharedIdentity }] });
  assert.deepEqual(creators(result.data.windows[0].fan), [A]);
  assert.deepEqual(creators(result.data.windows[1].fan), [B]);
});
test('Direct Access chat header and normal conversation identities cannot expose unrelated memberships', async t => {
  setup(t);
  for (const data of [{ participant: { id: fan }, directAccessWindow: { creatorId: A } }, { conversations: [{ participant: { id: fan } }] }]) {
    await sendMessageBadgeResponse({ req: { user: { _id: A } }, status() { return this; }, json() {} }, 200, 'Messages', data);
    assert.deepEqual(creators(data.participant || data.conversations[0].participant), [A]);
  }
});
