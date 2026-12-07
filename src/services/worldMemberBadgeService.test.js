import test from 'node:test';
import assert from 'node:assert/strict';
import PremiumMembership from '../models/PremiumMembership.js';
import FanProfile from '../models/FanProfile.js';
import CreatorProfile from '../models/CreatorProfile.js';
import { attachWorldMemberBadges, canSeeWorldBadge, sendMessageBadgeResponse } from './worldMemberBadgeService.js';
const id = '507f1f77bcf86cd799439011', other = '507f1f77bcf86cd799439012';
const query = rows => ({ select() { return this; }, populate() { return this; }, lean: async () => rows });
test('Only me hides World badge and number from everyone except its holder', () => {
  const profiles = [{ privacySettings: { showMemberBadge: 'only_me' } }];
  assert.equal(canSeeWorldBadge(id, other, profiles), false);
  assert.equal(canSeeWorldBadge(id, '', profiles), false);
  assert.equal(canSeeWorldBadge(id, id, profiles), true);
  assert.equal(canSeeWorldBadge(id, other, []), true);
});
test('assigned membership number is shown; hidden settings never query memberships', async t => {
  let visibility = 'everyone';
  t.mock.method(FanProfile, 'find', () => query([{ user: id, privacySettings: { showMemberBadge: visibility } }]));
  t.mock.method(CreatorProfile, 'find', () => query([]));
  const membership = { user: id, creator: { _id: other, name: 'Lina Tanaka', username: 'lina', status: 'active' }, premiumPublication: 'world', memberNumber: 49, status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 86400000), cancelAtPeriodEnd: true };
  const reads = t.mock.method(PremiumMembership, 'find', filter => { assert.deepEqual(filter.status.$in, ['ACTIVE', 'CANCEL_AT_PERIOD_END']); assert.ok(filter.currentPeriodEnd.$gt instanceof Date); return query([membership, { ...membership, memberNumber: 50, currentPeriodEnd: new Date(0) }, { ...membership, status: 'EXPIRED' }]); });
  const identity = { id };
  await attachWorldMemberBadges([identity], other, other);
  assert.equal(identity.memberBadges.length, 1);
  assert.equal(identity.memberBadges[0].label, 'Lina · #49');
  visibility = 'only_me';
  await attachWorldMemberBadges([identity], other, other);
  assert.deepEqual(identity.memberBadges, []);
  assert.equal(reads.mock.callCount(), 1);
  await attachWorldMemberBadges([identity], id, other);
  assert.equal(identity.memberBadges[0].memberNumber, 49);
});
test('creator account privacy also applies, and stale badge fields are stripped', async t => {
  t.mock.method(FanProfile, 'find', () => query([]));
  t.mock.method(CreatorProfile, 'find', () => query([{ user: id, privacySettings: { showMemberBadge: 'only_me' } }]));
  const identities = [{ id, memberBadge: { memberNumber: 49 }, memberBadges: [{ label: 'leak' }] }];
  await attachWorldMemberBadges(identities, other, other);
  assert.deepEqual(identities, [{ id, memberBadges: [], memberBadgeContextCreatorId: other }]);
});
test('Direct Access response uses the actual viewer for participant privacy', async t => {
  t.mock.method(FanProfile, 'find', () => query([{ user: id, privacySettings: { showMemberBadge: 'only_me' } }]));
  t.mock.method(CreatorProfile, 'find', () => query([]));
  const participant = { id, memberBadges: [{ label: 'Lina · #49' }] };
  let result;
  await sendMessageBadgeResponse({ req: { user: { _id: other } }, status() { return this; }, json(value) { result = value; } }, 200, 'Messages fetched', { participant, messages: [] });
  assert.deepEqual(result.data.participant.memberBadges, []);
});

test('cancelling renewal preserves the assigned badge until the paid period ends', async t => {
  t.mock.method(FanProfile, 'find', () => query([]));
  t.mock.method(CreatorProfile, 'find', () => query([]));
  t.mock.method(PremiumMembership, 'find', () => query([{ user: id, creator: { _id: other, name: 'Lina', username: 'lina', status: 'active' }, premiumPublication: 'world', memberNumber: 49, status: 'CANCEL_AT_PERIOD_END', currentPeriodEnd: new Date(Date.now() + 86400000) }]));
  const identity = { id };
  await attachWorldMemberBadges([identity], other, other);
  assert.equal(identity.memberBadges[0].memberNumber, 49);
});
