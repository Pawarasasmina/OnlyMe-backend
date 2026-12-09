import test from 'node:test';
import assert from 'node:assert/strict';
import User from '../models/User.js';
import { updateBusinessContact } from '../controllers/businessContactController.js';
import { validateBusinessContact } from '../validators/businessContactValidator.js';
import { serializeUnifiedProfile } from './unifiedProfileService.js';
test('contact validation normalizes phone and website and preserves worldwide place labels', () => {
  assert.equal(validateBusinessContact({ kind: 'call', value: '+94 (77) 123-4567' }).value, '+94771234567');
  assert.equal(validateBusinessContact({ kind: 'website', value: 'example.com' }).value, 'https://example.com/');
  assert.equal(validateBusinessContact({ kind: 'directions', value: 'Downtown Dubai, Dubai, UAE' }).value, 'Downtown Dubai, Dubai, UAE');
  for (const value of ['javascript:alert(1)', 'https://name:secret@example.com', 'not a url']) assert.throws(() => validateBusinessContact({ kind: 'website', value }));
  assert.throws(() => validateBusinessContact({ kind: 'call', value: 'abc1234567' }));
  assert.throws(() => validateBusinessContact({ kind: 'directions', value: '' }));
});
test('contact update changes only the authenticated owner contact field using the existing database', async t => {
  let filter, update;
  t.mock.method(User, 'findByIdAndUpdate', async (...args) => { [filter, update] = args; return { businessContact: { directions: 'Paris, France' } }; });
  const res = { status() { return this; }, json(body) { this.body = body; } };
  const fail = error => { throw error; };
  await updateBusinessContact({ user: { _id: 'owner', role: 'fan', profileAccountType: 'business' }, body: { kind: 'directions', value: 'Paris, France', userId: 'someone-else' } }, res, fail);
  assert.equal(filter, 'owner'); assert.deepEqual(update, { $set: { 'businessContact.directions': 'Paris, France' } });
  await assert.rejects(updateBusinessContact({ user: { _id: 'owner', role: 'fan', profileAccountType: 'personal' }, body: { kind: 'call', value: '1234567' } }, res, fail), /Business/);
});
test('unified profile returns saved contact details in preference to legacy profile values and preserves visibility choices', () => {
  const result = serializeUnifiedProfile({ owner: { _id: 'owner', role: 'fan', profileType: 'business', profileAccountType: 'business', name: 'Shop', businessContactButtonsConfigured: true, businessContactButtons: ['call', 'directions'], businessContact: { call: '+94771234567', directions: 'Paris, France', website: 'https://example.com' } }, roleProfile: { phoneNumber: 'old', city: 'Old city', socialLinks: [{ platform: 'Website', url: 'https://old.example' }] } });
  assert.deepEqual(result.profile.businessContact, { enabled: ['call','directions'], call: '+94771234567', directions: 'Paris, France', website: 'https://example.com/' });
});
