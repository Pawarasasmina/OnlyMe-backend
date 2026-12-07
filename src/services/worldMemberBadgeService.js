import mongoose from 'mongoose';
import PremiumMembership from '../models/PremiumMembership.js';
import FanProfile from '../models/FanProfile.js';
import CreatorProfile from '../models/CreatorProfile.js';
import { sendResponse } from '../utils/response.js';

export function canSeeWorldBadge(userId, viewerId, profiles = []) {
  return String(userId) === String(viewerId) || !profiles.some(profile => profile.privacySettings?.showMemberBadge === 'only_me');
}

export async function attachWorldMemberBadges(identities, viewerId, creatorContexts = []) {
  const contexts = identities.map((identity, index) => { const value = typeof creatorContexts === "string" ? creatorContexts : creatorContexts[index]; return mongoose.isValidObjectId(value) ? String(value) : null; });
  const ids = [...new Set(identities.map(user => String(user?.id || user?._id || '')).filter(id => mongoose.isValidObjectId(id)))];
  for (const [index, identity] of identities.entries()) { delete identity.memberBadge; identity.memberBadges = []; identity.memberBadgeContextCreatorId = contexts[index]; }
  const creatorIds = [...new Set(contexts.filter(Boolean))];
  if (!ids.length || !creatorIds.length) return;
  const [fans, creators] = await Promise.all([
    FanProfile.find({ user: { $in: ids } }).select('user privacySettings.showMemberBadge').lean(),
    CreatorProfile.find({ user: { $in: ids } }).select('user privacySettings.showMemberBadge').lean(),
  ]);
  const visible = ids.filter(id => canSeeWorldBadge(id, viewerId, [...fans, ...creators].filter(profile => String(profile.user) === id)));
  if (!visible.length) return;
  const now = new Date();
  const memberships = await PremiumMembership.find({ user: { $in: visible }, creator: { $in: creatorIds }, status: { $in: ['ACTIVE', 'CANCEL_AT_PERIOD_END'] }, currentPeriodEnd: { $gt: now }, memberNumber: { $gt: 0 } })
    .select('user creator premiumPublication memberNumber status currentPeriodEnd').populate('creator', 'name username status').lean();
  for (const [index, identity] of identities.entries()) {
    const id = String(identity.id || identity._id || '');
    if (!visible.includes(id) || !contexts[index]) continue;
    identity.memberBadges = memberships.filter(item => String(item.user) === id && String(item.creator?._id) === contexts[index] && ['ACTIVE', 'CANCEL_AT_PERIOD_END'].includes(item.status) && new Date(item.currentPeriodEnd) > now && item.creator?.status === 'active' && Number.isSafeInteger(item.memberNumber) && item.memberNumber > 0).map(item => ({
      worldId: String(item.premiumPublication), creatorId: String(item.creator._id), creatorName: item.creator.name || item.creator.username,
      creatorUsername: item.creator.username, memberNumber: item.memberNumber,
      label: `${String(item.creator.name || item.creator.username).split(/\s+/)[0]} · #${item.memberNumber}`,
    }));
  }
}

// Message identities are serialized separately from comments, but use the same privacy rule.
export async function sendMessageBadgeResponse(res, status, message, data = {}) {
  const identities = [], contexts = [];
  const identityId = value => String(value?._id || value?.id || value || '');
  const viewerId = res.req?.user?._id;
  const visit = (value, inheritedCreator = '') => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(item => visit(item, inheritedCreator)); return; }
    const creator = identityId(value.directAccessWindow?.creatorId || value.directAccessWindow?.creator || value.creatorId || inheritedCreator);
    for (const [key, child] of Object.entries(value)) {
      if (['participant', 'sender', 'fan', 'creator'].includes(key) && child && typeof child === 'object' && (child.id || child._id)) {
        value[key] = { ...child };
        identities.push(value[key]);
        contexts.push(creator || (key === 'participant' ? identityId(viewerId) : identityId(value.recipientId)));
      } else if (['conversations', 'messages', 'message', 'conversation', 'items', 'windows', 'window'].includes(key)) visit(child, creator);
    }
  };
  visit(data);
  if (identities.length) await attachWorldMemberBadges(identities, viewerId, contexts);
  return sendResponse(res, status, message, data);
}
