import test from 'node:test';
import assert from 'node:assert/strict';
import FanProfile from '../models/FanProfile.js';
import CreatorProfile from '../models/CreatorProfile.js';
import { getMyProfile, getMyAccountSettings } from './profileController.js';
const response = () => ({ status() { return this; }, json(body) { this.body = body; return this; } });
const fail = error => { throw error; };
test('registration email and phone remain visible after changing profile type without copying or deleting account data', async t => {
  for (const profileType of ['personal', 'creator', 'business']) {
    const user = { _id: '000000000000000000000001', role: 'fan', profileType, name: 'Saman Kumara', firstName: 'Saman', lastName: 'Kumara', username: 'saman', email: 'saman@example.com', phone: '+94771234567' };
    const profile = { _id: 'profile', phoneNumber: '', interests: [], privacySettings: {}, notificationPreferences: {} };
    const Model = profileType === 'personal' ? FanProfile : CreatorProfile;
    t.mock.method(Model, 'findOneAndUpdate', async () => profile);
    const res = response(); await getMyProfile({ user }, res, fail);
    assert.equal(res.body.data.account.email, user.email);
    assert.equal(res.body.data.profile.phoneNumber, user.phone);
    assert.equal(res.body.data.account.phone, user.phone);
    const settings = response(); await getMyAccountSettings({ user }, settings, fail);
    assert.equal(settings.body.data.preferences.phoneNumber, user.phone);
    profile.phoneNumber = '+94770000000';
    const changed = response(); await getMyProfile({ user }, changed, fail);
    assert.equal(changed.body.data.profile.phoneNumber, profile.phoneNumber);
  }
});
