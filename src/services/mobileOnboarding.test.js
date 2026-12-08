import test from 'node:test';
import assert from 'node:assert/strict';
import User from '../models/User.js';
import FanProfile from '../models/FanProfile.js';
import CreatorProfile from '../models/CreatorProfile.js';
import { initialOnboardingState, getOnboardingState, saveWelcome, saveInterests, saveProfileType, saveFaceStep, saveSuggestedPeople, acknowledgeTicket, completeOnboarding, saveInstincts } from './onboardingService.js';

test('mobile onboarding persists each account branch, resumes steps, and keeps completion when settings change', async t => {
  let user, profile;
  const professionalProfiles = [];
  t.mock.method(FanProfile, 'findOneAndUpdate', async () => profile);
  t.mock.method(CreatorProfile, 'findOneAndUpdate', async (...args) => { professionalProfiles.push(args); return {}; });
  t.mock.method(User, 'findByIdAndUpdate', async (_id, update) => {
    for (const [key, value] of Object.entries(update.$set)) {
      const parts = key.split('.'); let target = user;
      for (const part of parts.slice(0, -1)) target = target[part] ||= {};
      target[parts.at(-1)] = value;
    }
    return user;
  });
  for (const type of ['personal', 'creator', 'business']) {
    user = { _id: 'member-id', role: 'fan', name: 'New Member', username: `new.${type}`, memberNumber: 42, onboarding: initialOnboardingState() };
    profile = { interests: [], save: async () => {} };
    assert.equal((await getOnboardingState(user)).onboarding.currentStep, 'welcome');
    await assert.rejects(completeOnboarding(user), /Finish interests/);
    assert.equal((await saveWelcome(user)).onboarding.currentStep, 'interests');
    const interests = ['Travel', 'Food', 'Music'];
    assert.equal((await saveInterests(user, interests)).onboarding.currentStep, 'account-type');
    const selected = await saveProfileType(user, { profileType: type, category: type === 'personal' ? '' : 'Artist', contactButtons: ['call', 'website'] });
    assert.equal(selected.user.profileType, type);
    assert.equal(user.profileAccountType, type);
    assert.equal(selected.user.profileCategory, type === 'personal' ? '' : 'Artist');
    assert.equal(selected.onboarding.currentStep, 'show-your-face');
    assert.deepEqual(selected.user.businessContactButtons, type === 'business' ? ['call', 'website'] : []);
    assert.equal((await getOnboardingState(user)).onboarding.currentStep, 'show-your-face', 'relaunch resumes server state');
    assert.equal((await saveFaceStep(user)).onboarding.currentStep, 'fill-feed');
    assert.equal((await saveSuggestedPeople(user, [])).onboarding.currentStep, 'ticket');
    await assert.rejects(completeOnboarding(user), /ticket/);
    assert.equal((await acknowledgeTicket(user)).onboarding.currentStep, 'complete');
    assert.equal((await completeOnboarding(user)).onboarding.status, 'completed');
    const completedAt = user.onboarding.completedAt;
    await saveInterests(user, ['Fitness', 'Books', 'Wellness']);
    await saveInstincts(user, { contentDepth: 'deep' });
    assert.equal(user.onboarding.status, 'completed');
    assert.equal(user.onboarding.completedAt, completedAt);
    assert.deepEqual((await getOnboardingState(user)).profile.interests, ['Fitness', 'Books', 'Wellness']);
  }
  assert.equal(professionalProfiles.length, 2);
  user = { _id: 'later-member', role: 'fan', memberNumber: 100001, onboarding: { ...initialOnboardingState(), welcomeCompleted: true, interestsCompleted: true, accountTypeCompleted: true, faceAsked: true } };
  assert.equal((await saveSuggestedPeople(user, [])).onboarding.currentStep, 'complete', 'later members bypass early-member ticket');
});
