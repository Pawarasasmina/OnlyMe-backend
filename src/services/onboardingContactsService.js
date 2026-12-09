import ProfileRelationship from '../models/ProfileRelationship.js';
import User from '../models/User.js';
import FanProfile from '../models/FanProfile.js';
import CreatorProfile from '../models/CreatorProfile.js';
import { blockedUserIdsFor } from './profileRelationshipService.js';
import ApiError from '../utils/ApiError.js';

export function contactPhoneKeys(values) {
  if (!Array.isArray(values) || values.length > 500 || values.some(value => typeof value !== 'string' || value.length > 40)) throw new ApiError(400, 'Send up to 500 phone numbers per request');
  return [...new Set(values.flatMap(value => {
    let digits = value.replace(/\D/g, '');
    if (digits.startsWith('00')) digits = digits.slice(2);
    return digits.length >= 7 && digits.length <= 15 ? [digits, `+${digits}`] : [];
  }))];
}

// Address-book values are used only for this query; never stored or returned.
export async function matchOnboardingContacts(user, numbers) {
  const phones = contactPhoneKeys(numbers);
  if (!phones.length) return { suggestions: [] };
  const [blocked, followed] = await Promise.all([blockedUserIdsFor(user._id), ProfileRelationship.distinct('target', { actor: user._id, type: 'FOLLOW' })]);
  const users = await User.find({ phone: { $in: phones }, _id: { $nin: [user._id, ...blocked, ...followed] }, role: { $in: ['fan', 'creator'] }, status: 'active' }).select('_id name username avatar profileType role').limit(500).lean();
  const ids = users.map(item => item._id);
  const [fans, creators] = await Promise.all([
    FanProfile.find({ user: { $in: ids } }).select('user privacySettings.allowDiscovery').lean(),
    CreatorProfile.find({ user: { $in: ids } }).select('user privacySettings.allowDiscovery').lean(),
  ]);
  const fanById = new Map(fans.map(item => [String(item.user), item]));
  const creatorById = new Map(creators.map(item => [String(item.user), item]));
  return { suggestions: users.filter(item => {
    const professional = ['creator', 'business'].includes(item.profileType) || item.role === 'creator';
    const profile = professional ? creatorById.get(String(item._id)) || fanById.get(String(item._id)) : fanById.get(String(item._id)) || creatorById.get(String(item._id));
    return profile?.privacySettings?.allowDiscovery !== false;
  }).map(item => ({ id: String(item._id), name: item.name, username: item.username, avatar: item.avatar || '' })) };
}
