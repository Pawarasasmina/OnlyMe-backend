import mongoose from "mongoose";
import User from "../models/User.js";
import FanProfile from "../models/FanProfile.js";
import CreatorProfile from "../models/CreatorProfile.js";
import { sendResponse } from "../utils/response.js";
import { attachWorldMemberBadges } from './worldMemberBadgeService.js';
import Publication from '../models/Publication.js';
import FeedPost from '../models/FeedPost.js';
import WallPost from '../models/WallPost.js';

export function visibleMemberBadge(user, profiles = [], viewerId = "") {
  if (!user?._id) return false;
  return String(user._id) === String(viewerId) || !profiles.some(profile => profile?.privacySettings?.showMemberBadge === "only_me");
}

// Enrich only comment identities, never post authors or arbitrary authored text.
export async function attachCommentBadges(data, viewerId, contentCreatorId = '') {
  const authors = [], creatorContexts = [];
  const identityId = value => String(value?._id || value?.id || value || '');
  const visit = (value, comment = false, inheritedCreator = '') => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(item => visit(item, comment, inheritedCreator)); return; }
    const creator = comment ? inheritedCreator : identityId(value.creator || value.author || value.publication?.creator || value.world?.creator || value.post?.author || value.post?.creator || inheritedCreator);
    if (comment && value.author) {
      value.author = { ...value.author };
      authors.push(value.author); creatorContexts.push(creator);
    }
    for (const [key, child] of Object.entries(value)) {
      if (["comments", "comment", "replies", "reply", "previewComment"].includes(key)) visit(child, true, creator);
      else if (["post", "posts", "items", "engagement", "publication", "world", "seens", "wallPosts", "sharedWallPosts", "sharedSeens", "experiences", "planets"].includes(key)) visit(child, false, creator);
    }
  };
  visit(data, false, contentCreatorId);
  const ids = [...new Set(authors.map(author => String(author.id || author._id || "")).filter(id => mongoose.isValidObjectId(id)))];
  if (!ids.length) return data;
  const [users, fans, creators] = await Promise.all([
    User.find({ _id: { $in: ids }, "activeStatus.isActive": true })
      .select("activeStatus").lean(),
    FanProfile.find({ user: { $in: ids } }).select("user privacySettings.showMemberBadge").lean(),
    CreatorProfile.find({ user: { $in: ids } }).select("user privacySettings.showMemberBadge").lean(),
  ]);
  const badgesByUser = new Map();
  for (const user of users) {
    const emoji = String(user.activeStatus?.emoji || "").trim();
    if (!emoji) continue;
    badgesByUser.set(String(user._id), {
      emoji,
      label: String(user.activeStatus?.label || "").trim(),
      color: String(user.activeStatus?.color || "#9CCBFF"),
    });
  }
  const profiles = new Map();
  for (const profile of [...fans, ...creators]) {
    const id = String(profile.user);
    profiles.set(id, [...(profiles.get(id) || []), profile]);
  }
  for (const author of authors) {
    const id = String(author.id || author._id || "");
    delete author.memberBadge;
    delete author.memberBadges;
    author.statusBadge = visibleMemberBadge({ _id: id }, profiles.get(id), viewerId) ? (badgesByUser.get(id) || null) : null;
  }
  await attachWorldMemberBadges(authors, viewerId, creatorContexts);
  return data;
}

export async function sendCommentResponse(res, status, message, data = {}) {
  const req = res.req;
  let creatorId = '';
  // Engagement-only responses do not include their content owner. Resolve it
  // from the server route's record, never a client-supplied owner identifier.
  if (mongoose.isValidObjectId(req?.params?.id) && !data.post && !data.publication && !data.world) {
    const path = `${req.baseUrl || ''}${req.path || req.originalUrl || ''}`;
    const Model = /\/publications(?:\/|$)/.test(path) ? Publication : /\/posts(?:\/|$)/.test(path) ? FeedPost : /\/wall(?:\/|$)/.test(path) ? WallPost : null;
    if (Model && (data.engagement?.comments?.length || data.comments?.length || data.comment)) {
      const content = await Model.findById(req.params.id).select(Model === FeedPost ? 'author' : 'creator').lean();
      creatorId = String(content?.creator || content?.author || '');
    }
  }
  await attachCommentBadges(data, req?.user?._id, creatorId);
  return sendResponse(res, status, message, data);
}
