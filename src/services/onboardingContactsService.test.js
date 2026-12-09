import test from 'node:test';
import assert from 'node:assert/strict';
import User from '../models/User.js';
import FanProfile from '../models/FanProfile.js';
import CreatorProfile from '../models/CreatorProfile.js';
import UserBlock from '../models/UserBlock.js';
import ProfileRelationship from '../models/ProfileRelationship.js';
import { contactPhoneKeys, matchOnboardingContacts } from './onboardingContactsService.js';
test('contact phone matching normalizes formatting without guessing country codes and bounds requests', () => {
  assert.deepEqual(contactPhoneKeys(['+94 77-1234567', '0094771234567', 'bad']), ['94771234567', '+94771234567']);
  assert.throws(() => contactPhoneKeys(Array(501).fill('1234567')), /500/);
  assert.throws(() => contactPhoneKeys([{}]), /500/);
});
test('contact matches exclude self, blocked, followed and discovery-disabled accounts; response contains no phones', async t => {
  let query;
  const chain = value => ({ select: () => ({ lean: async () => value, limit: () => ({ lean: async () => value }) }) });
  t.mock.method(UserBlock, 'find', () => chain([{ blocker: 'me', blocked: 'blocked' }]));
  t.mock.method(ProfileRelationship, 'distinct', async () => ['followed']);
  t.mock.method(User, 'find', filter => { query = filter; return chain([{ _id: 'hidden', username: 'hidden', role: 'fan' }, { _id: 'friend', username: 'friend', name: 'Friend', phone: '+94771234567', role: 'fan' }]); });
  t.mock.method(FanProfile, 'find', () => chain([{ user: 'hidden', privacySettings: { allowDiscovery: false } }, { user: 'friend', privacySettings: { allowDiscovery: true } }]));
  t.mock.method(CreatorProfile, 'find', () => chain([]));
  const result = await matchOnboardingContacts({ _id: 'me' }, ['+94771234567']);
  assert.deepEqual(query._id.$nin, ['me', 'blocked', 'followed']);
  assert.deepEqual(result.suggestions.map(item => item.username), ['friend']);
  assert.equal(JSON.stringify(result).includes('9477'), false);
});
