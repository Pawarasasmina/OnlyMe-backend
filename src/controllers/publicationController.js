import { publishedSnapshotUsesMedia } from '../services/publicationRevisionMedia.js';
import { recommendationFeedPage, feedCutoff } from "../services/recommendationFeedService.js";
import { getRecommendationExclusions } from "../services/recommendationExclusionService.js";
import { getDiscoveryExclusions } from "../services/reachLimitService.js";
import crypto from "node:crypto";
import Chapter from "../models/Chapter.js";
import AnalyticsEvent from "../models/AnalyticsEvent.js";
import CreatorProfile from "../models/CreatorProfile.js";
import DAWindow from "../models/DAWindow.js";
import mongoose from "mongoose";
import Notification from "../models/Notification.js";
import PremiumMembership from "../models/PremiumMembership.js";
import Publication from "../models/Publication.js";
import PublicationPreference from "../models/PublicationPreference.js";
import PublicationSeries from "../models/PublicationSeries.js";
import ProfileRelationship from "../models/ProfileRelationship.js";
import SavedItem from "../models/SavedItem.js";
import SeenEngagement, { SEEN_REACTIONS } from "../models/SeenEngagement.js";
import StarsLedgerEntry from "../models/StarsLedgerEntry.js";
import User from "../models/User.js";
import UserBlock from "../models/UserBlock.js";
import WorldEntitlement from "../models/WorldEntitlement.js";
import WorldWaitlist from "../models/WorldWaitlist.js";
import ExperienceAccessRequest from "../models/ExperienceAccessRequest.js";
import { attachEntityMetadata } from "../services/contentEntityService.js";
import { canAccessPublicationAudience, seenVisibilityFilter, serializePublication } from "../services/publicationAccessService.js";
import GroupConversation from "../models/GroupConversation.js";
import GroupMessage from "../models/GroupMessage.js";
import { listOwnerWorldCircles } from "../services/worldCirclePreviewService.js";
import { addChapter, archivePublication, cancelPublishedRevision, createPublicationDraft, deletePlanet, deleteSeenPublication, ownerPublication, removeChapter, reorderChapters, restorePublication, resubmitPublication, startPublishedRevision, submitPublication, toggleSeenPinned, updateChapter, updatePublicationDraft } from "../services/publicationService.js";
import { deletePublicationFile, uploadPublicationFile, verifyPublicationAsset } from "../services/publicationMediaStorageService.js";
import { publicationEntitlement } from "../services/publicationEntitlementService.js";
import { serializePremiumWorldPricing, updatePremiumWorldPricing } from "../services/premiumWorldPricingService.js";
import { readCommentsEnabledSetting } from "../services/worldCommentsService.js";
import { env } from "../config/env.js";
import { MAX_MODERATORS_PER_EXPERIENCE, PREMIUM_PRICE_PRESETS, PREMIUM_WORLD_DEFAULT_CAPACITY, PREMIUM_WORLD_WAVE_SIZE, PUBLICATION_LIMITS, SEEN_CATEGORIES } from "../constants/publicationConstants.js";
import { safeUserProfile } from "../services/publicationModeratorService.js";
import ApiError from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendCommentResponse as sendResponse } from "../services/commentBadgeService.js";
import { getStarExchangeRate } from "../services/starExchangeService.js";
import { getActiveRecommendationConfig, personalizeCandidates, recentExposureIds } from "../services/recommendationService.js";
import { admitWorldWaitlist } from "../services/premiumMembershipService.js";
import { buildSeenPdf } from "../services/seenPdfService.js";
import { screenOffPlatform } from "../services/offPlatformFilterService.js";

const page = (req) => ({ page: Math.max(1, Number(req.query.page) || 1), limit: Math.min(50, Math.max(1, Number(req.query.limit) || 20)) });
const shareUrlFor = (item) => item.visibility === "LINK_ONLY" && item.shareToken ? `${String(env.clientUrl || "").replace(/\/+$/u, "")}/seen/${item._id}?access=${encodeURIComponent(item.shareToken)}` : null;
const normalizeSeriesName = (value) => String(value || "").trim().replace(/\s+/g, " ").slice(0, PUBLICATION_LIMITS.seriesName);
const normalizeSeriesKey = (value) => normalizeSeriesName(value).toLowerCase();
const normalizeSeriesDescription = (value) => String(value || "").trim().slice(0, PUBLICATION_LIMITS.description);
const seenReactionOrder = new Map(SEEN_REACTIONS.map((reaction, index) => [reaction, index]));
const sortSeenReactionRows = (rows = []) => rows.sort((first, second) => second.count - first.count || (seenReactionOrder.get(first._id.reaction) ?? 100) - (seenReactionOrder.get(second._id.reaction) ?? 100) || String(first._id.reaction).localeCompare(String(second._id.reaction)));
const ownerView = (publication, chapters, user) => { const item = publication.toObject ? publication.toObject() : publication; if (!item.submittedSnapshot || ["DRAFT", "CHANGES_REQUESTED"].includes(item.status)) item.submittedSnapshot = { metadata: item, chapters, version: item.draftVersion, frozenAt: new Date() }; return serializePublication(item, user); };
const safeSeriesMedia = (media) => media?.secureUrl ? { assetId: media.assetId, mediaType: media.mediaType, resourceType: media.resourceType, format: media.format, bytes: media.bytes, width: media.width, height: media.height, duration: media.duration, secureUrl: media.secureUrl } : null;
const serializeSeriesSeen = (item) => ({ id: String(item._id || item.id), title: item.title || "Untitled Seen", summary: item.summary || "", coverMedia: safeSeriesMedia(item.coverMedia), chapterCount: item.chapters?.length || item.chapterCount || 0, status: item.status, publishedAt: item.publishedAt, updatedAt: item.updatedAt });
const serializeSeries = (series, seens = []) => {
  const previewSeens = seens.slice(0, 4).map(serializeSeriesSeen);
  return { id: String(series._id || series.id), name: series.name, title: series.name, description: series.description || "", coverMedia: safeSeriesMedia(series.coverMedia) || previewSeens.find((item) => item.coverMedia)?.coverMedia || null, seenCount: seens.length, previewSeens, isPinned: Boolean(series.isPinned), sortOrder: Number(series.sortOrder || 0), createdAt: series.createdAt, updatedAt: series.updatedAt };
};
const ensureSeriesId = (id) => { if (!mongoose.isValidObjectId(id)) throw new ApiError(400, "Invalid Series ID"); };
const ensureSeenId = (id) => { if (!mongoose.isValidObjectId(id)) throw new ApiError(400, "Invalid Seen ID"); };
const ensurePublicationId = (id) => { if (!mongoose.isValidObjectId(id)) throw new ApiError(400, "Invalid publication ID"); };
const ownerSeries = async (creatorId, id) => { ensureSeriesId(id); const series = await PublicationSeries.findOne({ _id: id, creator: creatorId, archivedAt: null }); if (!series) throw new ApiError(404, "Series not found"); return series; };
const ownerSeen = async (creatorId, id) => { ensureSeenId(id); const seen = await Publication.findOne({ _id: id, creator: creatorId, kind: "SEEN", status: { $ne: "REMOVED" } }); if (!seen) throw new ApiError(404, "Seen not found"); return seen; };
const ownerWorld = async (creatorId, id) => { ensurePublicationId(id); const publication = await Publication.findOne({ _id: id, creator: creatorId, kind: { $in: ["WORLD", "PREMIUM_WORLD", "EXPERIENCE"] }, status: { $ne: "REMOVED" } }).select("+submittedSnapshot +shareToken"); if (!publication) throw new ApiError(404, "Experience not found"); return publication; };
const visibleSeriesSeenFilter = (seriesId, viewer, series) => {
  const owner = viewer?._id && String(viewer._id) === String(series.creator?._id || series.creator);
  return { series: seriesId, kind: "SEEN", status: owner ? { $in: ["DRAFT", "CHANGES_REQUESTED", "PUBLISHED"] } : { $in: ["PUBLISHED", "CHANGES_REQUESTED"] }, ...(owner ? {} : { publishedSnapshot: { $exists: true } }) };
};
const monthAgo = () => new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
const weekAgo = () => new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
const dayBucket = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const updateSnapshotMetadata = (publication, values) => {
  const snapshotKeys = publication.status === "CHANGES_REQUESTED"
    ? ["submittedSnapshot"]
    : ["submittedSnapshot", "publishedSnapshot"];
  for (const snapshotKey of snapshotKeys) {
    if (!publication[snapshotKey]?.metadata) continue;
    publication[snapshotKey].metadata = { ...publication[snapshotKey].metadata, ...values };
    publication.markModified(`${snapshotKey}.metadata`);
  }
};
const startWorldRevisionIfPublished = async (creatorId, publication) => ["PUBLISHED", "PENDING_REVIEW"].includes(publication.status) && ["WORLD", "PREMIUM_WORLD"].includes(publication.kind)
  ? startPublishedRevision(creatorId, publication._id, { statusVersion: publication.statusVersion })
  : publication;
const premiumWorldForCreator = (creatorId) => Publication.findOne({ creator: creatorId, kind: "PREMIUM_WORLD", status: { $in: ["DRAFT", "PENDING_REVIEW", "CHANGES_REQUESTED", "PUBLISHED"] } }).select("+submittedSnapshot");
async function syncExperienceWithPremiumWorld(creatorId, experienceId, included, premiumWorld = null) {
  const world = premiumWorld || await premiumWorldForCreator(creatorId);
  if (!world) {
    if (included) throw new ApiError(409, "Create your Premium World before including this Experience");
    return;
  }
  const ids = (world.includedExperienceIds || []).map(String);
  world.includedExperienceIds = included
    ? [...new Set([...ids, String(experienceId)])]
    : ids.filter((id) => id !== String(experienceId));
  world.statusVersion += 1;
  updateSnapshotMetadata(world, { includedExperienceIds: world.includedExperienceIds });
  await world.save();
}
const snapshotChapter = (chapter) => ({
  stableChapterId: chapter.stableChapterId,
  order: chapter.order,
  title: chapter.title,
  blocks: chapter.blocks.map((block) => (block.toObject ? block.toObject() : block)),
  isPreview: chapter.isPreview,
  releaseMode: chapter.releaseMode,
  releaseAt: chapter.releaseAt,
  draftVersion: chapter.draftVersion,
});
const upsertSnapshotChapter = (publication, chapter) => {
  const nextChapter = snapshotChapter(chapter);
  const snapshotKeys = publication.status === "CHANGES_REQUESTED"
    ? ["submittedSnapshot"]
    : ["submittedSnapshot", "publishedSnapshot"];
  for (const snapshotKey of snapshotKeys) {
    if (!publication[snapshotKey]?.chapters) continue;
    const chapters = publication[snapshotKey].chapters || [];
    const index = chapters.findIndex((item) => item.stableChapterId === chapter.stableChapterId);
    publication[snapshotKey].chapters = index >= 0
      ? chapters.map((item, itemIndex) => itemIndex === index ? nextChapter : item)
      : [...chapters, nextChapter].sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
    publication.markModified(`${snapshotKey}.chapters`);
  }
};
const activeMembershipFilter = (publicationId) => ({ premiumPublication: publicationId, status: { $in: ["ACTIVE", "CANCEL_AT_PERIOD_END"] }, currentPeriodEnd: { $gt: new Date() } });
const memberWorldAccessFilter = (publicationId, userId) => ({ premiumPublication: publicationId, user: userId, status: { $in: ["ACTIVE", "CANCEL_AT_PERIOD_END"] }, currentPeriodEnd: { $gt: new Date() } });
const serializeMemberComment = (item, reactionsByComment, viewerReactionByComment, savedCommentIds) => {
  const breakdown = reactionsByComment.get(String(item._id)) || {};
  const ordered = sortSeenReactionRows(Object.entries(breakdown).map(([_id, count]) => ({ _id: { reaction: _id }, count })));
  return {
    id: String(item._id),
    parentCommentId: item.parentComment ? String(item.parentComment) : null,
    text: item.text,
    createdAt: item.createdAt,
    author: { id: String(item.user?._id || item.user || ""), name: item.user?.name || item.user?.username || "User", username: item.user?.username || "", avatar: item.user?.avatar || "" },
    reactionCount: ordered.reduce((total, row) => total + row.count, 0),
    reactionBreakdown: breakdown,
    topReactions: ordered.slice(0, 3).map((row) => row._id.reaction),
    viewerReaction: viewerReactionByComment.get(String(item._id)) || null,
    viewerSaved: savedCommentIds.has(String(item._id)),
    replies: [],
  };
};
async function memberWorldEngagement(publicationId, viewerId) {
  const [counts, viewerRows, comments, commentReactionRows, viewerCommentReactions] = await Promise.all([
    SeenEngagement.aggregate([{ $match: { publication: new mongoose.Types.ObjectId(publicationId) } }, { $group: { _id: "$type", count: { $sum: 1 } } }]),
    SeenEngagement.find({ publication: publicationId, user: viewerId, type: { $in: ["REACTION", "SHARE", "SAVE"] } }).lean(),
    SeenEngagement.find({ publication: publicationId, type: "COMMENT" }).sort({ createdAt: -1 }).limit(50).populate("user", "name username avatar").lean(),
    SeenEngagement.aggregate([{ $match: { publication: new mongoose.Types.ObjectId(publicationId), type: "COMMENT_REACTION" } }, { $group: { _id: { comment: "$parentComment", reaction: { $ifNull: ["$reaction", "LIKE"] } }, count: { $sum: 1 } } }]),
    SeenEngagement.find({ publication: publicationId, user: viewerId, type: "COMMENT_REACTION" }).select("parentComment reaction").lean(),
  ]);
  const savedCommentRows = comments.length ? await SavedItem.find({ user: viewerId, targetType: "comment", targetModel: "SeenEngagement", targetId: { $in: comments.map((item) => item._id) } }).select("targetId").lean() : [];
  const savedCommentIds = new Set(savedCommentRows.map((item) => String(item.targetId)));
  const count = Object.fromEntries(counts.map((item) => [item._id, item.count]));
  const reactionsByComment = new Map();
  commentReactionRows.forEach((row) => {
    const id = String(row._id.comment);
    const current = reactionsByComment.get(id) || {};
    current[row._id.reaction] = row.count;
    reactionsByComment.set(id, current);
  });
  const viewerReactionByComment = new Map(viewerCommentReactions.map((row) => [String(row.parentComment), row.reaction || "LIKE"]));
  const serialized = comments.reverse().map((item) => serializeMemberComment(item, reactionsByComment, viewerReactionByComment, savedCommentIds));
  const byId = new Map(serialized.map((item) => [item.id, item]));
  const topLevelComments = [];
  serialized.forEach((item) => {
    const parent = item.parentCommentId && byId.get(item.parentCommentId);
    if (parent) parent.replies.push(item);
    else topLevelComments.push(item);
  });
  return {
    commentCount: count.COMMENT || 0,
    reactionCount: count.REACTION || 0,
    saveCount: count.SAVE || 0,
    shareCount: count.SHARE || 0,
    viewCount: (count.WALKED || 0) + (count.REACTION || 0) + (count.COMMENT || 0) + (count.SHARE || 0) + (count.SAVE || 0),
    viewerReaction: viewerRows.find((item) => item.type === "REACTION")?.reaction || null,
    viewerShared: Boolean(viewerRows.find((item) => item.type === "SHARE")),
    viewerSaved: Boolean(viewerRows.find((item) => item.type === "SAVE")),
    comments: topLevelComments,
  };
}
async function serializeMemberWorld(publication, user) {
  const publicationId = publication._id;
  const ownerId = publication.creator?._id || publication.creator;
  const isOwner = String(ownerId) === String(user._id) || user.role === "admin";
  const membership = isOwner ? null : await PremiumMembership.findOne(memberWorldAccessFilter(publicationId, user._id)).select("status createdAt currentPeriodStart currentPeriodEnd memberNumber starsPerPeriod cancelAtPeriodEnd").lean();
  if (!isOwner && !membership) throw new ApiError(403, "Join this World to step inside");
  const activeFilter = activeMembershipFilter(publicationId);
  const [memberCount, totalMemberships, engagement, includedExperiences, freeSeensWithBonuses] = await Promise.all([
    PremiumMembership.countDocuments(activeFilter),
    PremiumMembership.countDocuments({ premiumPublication: publicationId }),
    memberWorldEngagement(publicationId, user._id),
    publication.includedExperienceIds?.length ? Publication.find({ _id: { $in: publication.includedExperienceIds }, creator: publication.creator, kind: "SEEN", "pricing.mode": "ONE_TIME", status: { $ne: "REMOVED" } }).lean() : [],
    Publication.find({ creator: publication.creator, kind: "SEEN", status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] }, "publishedSnapshot.metadata.pricing.mode": "FREE", "publishedSnapshot.chapters.worldBonus": true }).select("title coverMedia publishedSnapshot").lean(),
  ]);
  const serialized = serializePublication(publication, user, { audienceAllowed: true, entitlement: "ACTIVE_PREMIUM_MEMBER" });
  if (!serialized) throw new ApiError(404, "World not found");
  serialized.includedExperiences = includedExperiences.map((item) => {
    const experienceChapters = item.publishedSnapshot?.chapters || item.submittedSnapshot?.chapters || [];
    return { id: String(item._id), title: item.publishedSnapshot?.metadata?.title || item.title, summary: item.publishedSnapshot?.metadata?.summary || item.summary, category: item.publishedSnapshot?.metadata?.category || item.category, coverMedia: item.publishedSnapshot?.metadata?.coverMedia || item.coverMedia || null, chapterCount: experienceChapters.length, chapters: experienceChapters.map((chapter, index) => ({ id: String(chapter.id || chapter._id || chapter.stableChapterId || index), stableChapterId: chapter.stableChapterId || null, title: chapter.title || `Chapter ${index + 1}`, summary: chapter.summary || "" })), pricing: item.publishedSnapshot?.metadata?.pricing || item.pricing, included: true };
  });
  serialized.bonusChapters = freeSeensWithBonuses.flatMap((item) => {
    const metadata = item.publishedSnapshot?.metadata || item;
    return (item.publishedSnapshot?.chapters || []).map((chapter, chapterIndex) => ({ chapter, chapterIndex })).filter(({ chapter }) => chapter.worldBonus).map(({ chapter, chapterIndex }) => ({ id: `${item._id}:${chapter.stableChapterId}`, seenId: String(item._id), seenTitle: metadata.title || item.title, coverMedia: metadata.coverMedia || item.coverMedia || null, chapterId: chapter.stableChapterId, chapterIndex, title: chapter.title || `Bonus chapter ${chapterIndex + 1}` }));
  });
  serialized.viewer = { isOwner, isMember: Boolean(isOwner || membership), membershipStatus: membership?.status || (isOwner ? "OWNER" : null), memberNumber: membership?.memberNumber || null, currentPeriodEnd: membership?.currentPeriodEnd || null };
  serialized.members = { count: memberCount };
  return {
    world: serialized,
    membership: membership ? { id: String(membership._id), status: membership.status, memberNumber: membership.memberNumber, joinedAt: membership.createdAt || membership.currentPeriodStart, currentPeriodStart: membership.currentPeriodStart, currentPeriodEnd: membership.currentPeriodEnd, starsPerPeriod: membership.starsPerPeriod, cancelAtPeriodEnd: Boolean(membership.cancelAtPeriodEnd) } : { status: isOwner ? "OWNER" : null, active: isOwner },
    stats: { chapterCount: serialized.chapters?.length || 0, memberCount, commentCount: engagement.commentCount, totalMemberships },
    engagement,
  };
}
async function serializeWorldManagement(publication, user) {
  const publicationId = publication._id;
  const now = new Date();
  const sinceWeek = weekAgo();
  const sincePreviousWeek = new Date(sinceWeek.getTime() - 7 * 24 * 60 * 60 * 1000);
  const [chapters, residentCount, membershipRows, directAccessWaiting, engagementRows, dailyEngagementRows, ledgerRows, analyticsRows, includedExperiences, moderators, waitingListCount, ownerCount, starsPerUsd, privateCircles] = await Promise.all([
    Chapter.find({ publication: publicationId }).sort({ order: 1 }).lean(),
    PremiumMembership.countDocuments(activeMembershipFilter(publicationId)),
    PremiumMembership.aggregate([{ $match: activeMembershipFilter(publicationId) }, { $group: { _id: null, recurringStars: { $sum: "$starsPerPeriod" } } }]),
    DAWindow.countDocuments({ creator: publication.creator, settlementStatus: "HELD", status: { $in: ["OPEN", "ANSWERED", "CLOSED"] } }),
    SeenEngagement.aggregate([{ $match: { publication: publicationId } }, { $group: { _id: "$type", count: { $sum: 1 } } }]),
    SeenEngagement.aggregate([{ $match: { publication: publicationId, createdAt: { $gte: sincePreviousWeek } } }, { $group: { _id: { type: "$type", day: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } } }, count: { $sum: 1 } } }]),
    StarsLedgerEntry.aggregate([{ $match: { accountUser: publication.creator, publication: publicationId, direction: "CREDIT", entryType: { $in: ["PREMIUM_CREATOR_EARNING", "WORLD_CREATOR_EARNING"] }, createdAt: { $gte: monthAgo() } } }, { $group: { _id: "$entryType", stars: { $sum: "$starsAmount" } } }]),
    AnalyticsEvent.aggregate([{ $match: { entityId: String(publicationId), entityType: { $in: ["world", "publication", "seen"] }, createdAt: { $gte: sincePreviousWeek } } }, { $group: { _id: { eventType: "$eventType", day: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } } }, count: { $sum: 1 }, users: { $addToSet: "$userId" } } }]),
    publication.includedExperienceIds?.length ? Publication.find({ _id: { $in: publication.includedExperienceIds }, creator: publication.creator, kind: "SEEN", "pricing.mode": "ONE_TIME", status: { $ne: "REMOVED" } }).lean() : [],
    publication.worldModerators?.length ? User.find({ _id: { $in: publication.worldModerators.map((item) => item.user) } }).select("name username avatar isVerified").lean() : [],
    WorldWaitlist.countDocuments({ publication: publicationId, status: "WAITING" }),
    WorldEntitlement.countDocuments({ publication: publicationId, status: "ACTIVE" }),
    getStarExchangeRate(),
    listOwnerWorldCircles(publicationId),
  ]);
  const engagement = Object.fromEntries(engagementRows.map((row) => [row._id, row.count]));
  const ledger = Object.fromEntries(ledgerRows.map((row) => [row._id, row.stars]));
  const todayKey = new Date().toISOString().slice(0, 10);
  const daily = Array.from({ length: 7 }, (_, index) => {
    const day = dayBucket(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (6 - index)));
    const key = day.toISOString().slice(0, 10);
    const engagementViews = dailyEngagementRows.filter((row) => row._id.day === key && ["WALKED", "SHARE", "COMMENT", "SAVE", "REACTION"].includes(row._id.type)).reduce((sum, row) => sum + row.count, 0);
    const analyticsViews = analyticsRows.filter((row) => row._id.day === key && ["CONTENT_IMPRESSION", "CONTENT_OPENED", "CONTENT_VIEW", "SEEN_VIEW"].includes(row._id.eventType)).reduce((sum, row) => sum + row.count, 0);
    return { date: key, views: engagementViews + analyticsViews, current: key === todayKey };
  });
  const serialized = ownerView(publication, chapters, user);
  serialized.privateCircles = privateCircles;
  const capacity = publication.worldSeatCapacity ?? PREMIUM_WORLD_DEFAULT_CAPACITY;
  const recurringStars = membershipRows[0]?.recurringStars || 0;
  const viewTypes = new Set(["WALKED", "SHARE", "COMMENT", "SAVE", "REACTION"]);
  const analyticsViewTypes = new Set(["CONTENT_IMPRESSION", "CONTENT_OPENED", "CONTENT_VIEW", "SEEN_VIEW"]);
  const weekBoundary = sinceWeek.toISOString().slice(0, 10);
  const weeklyEngagementViews = (current) => dailyEngagementRows.filter((row) => viewTypes.has(row._id.type) && (current ? row._id.day >= weekBoundary : row._id.day < weekBoundary)).reduce((sum, row) => sum + Number(row.count || 0), 0);
  const weeklyAnalyticsViews = (current) => analyticsRows.filter((row) => analyticsViewTypes.has(row._id.eventType) && (current ? row._id.day >= weekBoundary : row._id.day < weekBoundary)).reduce((sum, row) => sum + Number(row.count || 0), 0);
  const currentWeekViews = weeklyEngagementViews(true) + weeklyAnalyticsViews(true);
  const previousWeekViews = weeklyEngagementViews(false) + weeklyAnalyticsViews(false);
  const weekChangePercent = previousWeekViews > 0 ? Math.round(((currentWeekViews - previousWeekViews) / previousWeekViews) * 100) : null;
  const creatorEarningsStars30d = (ledger.PREMIUM_CREATOR_EARNING || 0) + (ledger.WORLD_CREATOR_EARNING || 0);
  return {
    publication: serialized,
    management: {
      seatStatus: {
        foundingCapacity: publication.worldFoundingCapacity || PREMIUM_WORLD_DEFAULT_CAPACITY,
        occupiedSeats: residentCount,
        capacity,
        unlimited: publication.worldSeatCapacity === null,
        waitingListCount,
        waitingListAvailable: residentCount >= capacity || waitingListCount > 0,
        waveSize: publication.worldWaveSize || PREMIUM_WORLD_WAVE_SIZE,
      },
      subscription: {
        priceStars: publication.pricing?.starsAmount || null,
        pricePresets: PREMIUM_PRICE_PRESETS,
        memberPriceLocked: publication.memberPriceLocked !== false,
        firstMonthOfferEnabled: Boolean(publication.firstMonthOfferEnabled),
        directAccessIncluded: publication.directAccessIncluded !== false,
        directAccessIncludedReplies: Number(publication.directAccessIncludedReplies || 1),
      },
      directAccess: { waiting: directAccessWaiting, memberPriority: true, includedReplies: Number(publication.directAccessIncludedReplies || 1) },
      comments: { enabled: publication.commentsEnabled !== false, count: engagement.COMMENT || 0 },
      stories: { previewLimit: 3, freePreviewCount: chapters.filter((chapter) => chapter.isPreview).length, items: chapters },
      includedExperiences: includedExperiences.map((item) => ({ id: String(item._id), title: item.title, summary: item.summary, coverMedia: item.coverMedia || null, chapterCount: item.publishedSnapshot?.chapters?.length || item.submittedSnapshot?.chapters?.length || 0, pricing: item.pricing, included: true })),
      moderators: moderators.map(safeUserProfile).filter(Boolean),
      moderatorLimit: MAX_MODERATORS_PER_EXPERIENCE,
      analytics: {
        supported: true,
        daily,
        views: (engagement.WALKED || 0) + (engagement.REACTION || 0) + (engagement.COMMENT || 0) + (engagement.SHARE || 0) + (engagement.SAVE || 0),
        todayViews: daily.find((item) => item.current)?.views || 0,
        residents: residentCount,
        shares: engagement.SHARE || 0,
        comments: engagement.COMMENT || 0,
        grossRevenueStars30d: creatorEarningsStars30d,
        creatorEarningsStars30d,
        creatorEarningsUsd30d: creatorEarningsStars30d / Number(starsPerUsd || 10),
        estimatedRecurringStars: recurringStars,
        owners: publication.kind === "EXPERIENCE" ? ownerCount : residentCount,
        weekChangePercent,
        readToEnd: null,
        stayOnRate: null,
      },
    },
  };
}
export const listMine = asyncHandler(async (req, res) => { const paging = page(req); const filter = { creator: req.user._id }; if (req.query.kind) filter.kind = req.query.kind.includes(",") ? { $in: req.query.kind.split(",") } : req.query.kind; if (req.query.status) filter.status = req.query.status; const [items, total] = await Promise.all([Publication.find(filter).select("+shareToken").populate("series", "name").sort({ updatedAt: -1 }).skip((paging.page - 1) * paging.limit).limit(paging.limit).lean(), Publication.countDocuments(filter)]); const publicationIds = items.map((item) => item._id); const [counts, residentRows, ownerRows] = await Promise.all([Chapter.aggregate([{ $match: { publication: { $in: publicationIds } } }, { $group: { _id: "$publication", count: { $sum: 1 }, previewCount: { $sum: { $cond: ["$isPreview", 1, 0] } } } }]), PremiumMembership.aggregate([{ $match: { creator: req.user._id, premiumPublication: { $in: publicationIds }, status: { $in: ["ACTIVE", "CANCEL_AT_PERIOD_END"] }, currentPeriodEnd: { $gt: new Date() } } }, { $group: { _id: "$premiumPublication", residentCount: { $sum: 1 }, monthlyStars: { $sum: "$starsPerPeriod" } } }]), WorldEntitlement.aggregate([{ $match: { publication: { $in: publicationIds }, status: "ACTIVE" } }, { $group: { _id: "$publication", ownerCount: { $sum: 1 } } }])]); const chapterCounts = new Map(counts.map((entry) => [String(entry._id), entry])); const residentCounts = new Map(residentRows.map((entry) => [String(entry._id), entry])); const ownerCounts = new Map(ownerRows.map((entry) => [String(entry._id), Number(entry.ownerCount) || 0])); return sendResponse(res, 200, "Publications fetched", { items: items.map((item) => { const residents = residentCounts.get(String(item._id)); return { id: item._id, kind: item.kind, title: item.title, summary: item.summary, category: item.category, series: item.series ? { id: String(item.series._id), name: item.series.name } : null, seriesId: item.series?._id ? String(item.series._id) : null, visibility: item.visibility || "PUBLIC", shareUrl: shareUrlFor(item), coverMedia: item.coverMedia ? { mediaType: item.coverMedia.mediaType, format: item.coverMedia.format, width: item.coverMedia.width, height: item.coverMedia.height, secureUrl: item.coverMedia.secureUrl } : null, chapterCount: chapterCounts.get(String(item._id))?.count || 0, previewCount: chapterCounts.get(String(item._id))?.previewCount || 0, ownerCount: ownerCounts.get(String(item._id)) || 0, residentCount: residents?.residentCount || 0, monthlyStars: residents?.monthlyStars || 0, pricing: item.pricing, planet: item.planet, status: item.status, statusVersion: item.statusVersion, draftVersion: item.draftVersion, submittedAt: item.submittedAt, publishedAt: item.publishedAt, archivedAt: item.archivedAt, createdAt: item.createdAt, updatedAt: item.updatedAt }; }), pagination: { ...paging, total, pages: Math.max(1, Math.ceil(total / paging.limit)) } }); });
export const getMine = asyncHandler(async (req, res) => { const { publication, chapters } = await ownerPublication(req.user._id, req.params.id); await attachEntityMetadata(publication, req.user); return sendResponse(res, 200, "Publication fetched", { publication: ownerView(publication, chapters, req.user) }); });
export const getWorldManagement = asyncHandler(async (req, res) => {
  const publication = await ownerWorld(req.user._id, req.params.id);
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 200, "World management fetched", await serializeWorldManagement(publication, req.user));
});
export const getMemberWorld = asyncHandler(async (req, res) => {
  ensurePublicationId(req.params.id);
  const publication = await Publication.findOne({ _id: req.params.id, kind: "PREMIUM_WORLD", status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] }, publishedSnapshot: { $exists: true } })
    .select("+shareToken")
    .populate("creator", "name username avatar isVerified status")
    .lean();
  if (!publication) throw new ApiError(404, "World not found");
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 200, "Member World fetched", await serializeMemberWorld(publication, req.user));
});
export const getWorldPricing = asyncHandler(async (req, res) => {
  const publication = await ownerWorld(req.user._id, req.params.id);
  return sendResponse(res, 200, "World pricing fetched", { pricing: await serializePremiumWorldPricing(publication) });
});
export const updateWorldPricing = asyncHandler(async (req, res) => {
  const monthlyStars = req.body.monthlyStars ?? req.body.monthlyCoins ?? req.body.priceStars;
  const { publication, pricing } = await updatePremiumWorldPricing({ creatorId: req.user._id, publicationId: req.params.id, monthlyStars });
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 200, "World price updated", { ...(await serializeWorldManagement(publication, req.user)), pricing });
});
export const updateWorldManagement = asyncHandler(async (req, res) => {
  let publication = await ownerWorld(req.user._id, req.params.id);
  const updates = {};
  let premiumWorld = null;
  if (Object.hasOwn(req.body, "priceStars") || Object.hasOwn(req.body, "monthlyStars") || Object.hasOwn(req.body, "monthlyCoins")) {
    throw new ApiError(400, "Use the World pricing endpoint to change subscription price", "WORLD_PRICING_ENDPOINT_REQUIRED");
  }
  if (Object.hasOwn(req.body, "title") || Object.hasOwn(req.body, "name")) {
    const title = String(req.body.title ?? req.body.name ?? "").trim().replace(/\s+/g, " ");
    if (!title || title.length > 30) throw new ApiError(400, "World name must be between 1 and 30 characters");
    updates.title = title;
  }
  if (Object.hasOwn(req.body, "description")) {
    updates.description = String(req.body.description || "").trim().slice(0, PUBLICATION_LIMITS.description);
    updates.summary = updates.description.slice(0, PUBLICATION_LIMITS.summary);
  }
  if (Object.hasOwn(req.body, "ownerWelcomeNote")) {
    const ownerWelcomeNote = String(req.body.ownerWelcomeNote || "").trim();
    if (ownerWelcomeNote.length > 500) throw new ApiError(400, "Welcome message cannot exceed 500 characters");
    updates.ownerWelcomeNote = ownerWelcomeNote;
  }
  if (Object.hasOwn(req.body, "planetFaceEmoji") || Object.hasOwn(req.body, "planetEmoji")) {
    const emoji = String(req.body.planetFaceEmoji ?? req.body.planetEmoji ?? "").trim();
    if (!emoji || emoji.length > 16) throw new ApiError(400, "Choose one planet face emoji");
    updates["planet.faceEmoji"] = emoji;
  }
  const commentsEnabled = readCommentsEnabledSetting(req.body);
  if (commentsEnabled !== undefined) updates.commentsEnabled = commentsEnabled;
  if (Object.hasOwn(req.body, "firstMonthOfferEnabled")) updates.firstMonthOfferEnabled = req.body.firstMonthOfferEnabled === true;
  if (Object.hasOwn(req.body, "directAccessIncluded")) updates.directAccessIncluded = req.body.directAccessIncluded === true;
  if (Object.hasOwn(req.body, "directAccessIncludedReplies")) {
    const replies = Number(req.body.directAccessIncludedReplies);
    if (!Number.isSafeInteger(replies) || replies < 0 || replies > 3) throw new ApiError(400, "Included replies must be between 0 and 3");
    updates.directAccessIncludedReplies = replies;
  }
  if (Object.hasOwn(req.body, "allowDownload")) updates.allowDownload = req.body.allowDownload === true;
  if (Object.hasOwn(req.body, "captionsEnabled")) updates.captionsEnabled = req.body.captionsEnabled !== false;
  if (Object.hasOwn(req.body, "includedInWorld")) {
    updates.includedInWorld = req.body.includedInWorld === true;
    if (publication.kind !== "EXPERIENCE") throw new ApiError(400, "Only Experiences can be included in a Premium World");
    premiumWorld = await premiumWorldForCreator(req.user._id);
    if (updates.includedInWorld && !premiumWorld) throw new ApiError(409, "Create your Premium World before including this Experience");
  }
  if (Object.hasOwn(req.body, "taggedPeople")) {
    if (publication.kind !== "EXPERIENCE") throw new ApiError(400, "People can only be tagged in an Experience");
    const taggedPeople = [...new Set((Array.isArray(req.body.taggedPeople) ? req.body.taggedPeople : []).map(String))];
    if (taggedPeople.length > 10 || taggedPeople.some((id) => !mongoose.isValidObjectId(id) || id === String(req.user._id))) throw new ApiError(400, "Choose up to 10 valid people");
    const existingCount = await User.countDocuments({ _id: { $in: taggedPeople }, role: { $in: ["fan", "creator"] }, status: "active" });
    if (existingCount !== taggedPeople.length) throw new ApiError(400, "One or more tagged people are unavailable");
    updates.taggedPeople = taggedPeople;
  }
  if (!Object.keys(updates).length) return sendResponse(res, 200, "World unchanged", await serializeWorldManagement(publication, req.user));
  const moderationRelevant = ["title", "description", "summary", "ownerWelcomeNote", "includedInWorld", "taggedPeople"].some((field) => Object.hasOwn(updates, field)) || Object.hasOwn(updates, "planet.faceEmoji");
  if (moderationRelevant) publication = await startWorldRevisionIfPublished(req.user._id, publication);
  const planetFaceEmoji = updates["planet.faceEmoji"];
  delete updates["planet.faceEmoji"];
  Object.assign(publication, updates);
  if (planetFaceEmoji) {
    publication.set("planet.faceEmoji", planetFaceEmoji);
    if (!publication.planet?.emoji) publication.set("planet.emoji", "🪐");
  }
  publication.statusVersion += 1;
  const snapshotUpdates = { ...updates };
  if (planetFaceEmoji) snapshotUpdates.planet = { ...(publication.planet?.toObject?.() || publication.planet || {}), faceEmoji: planetFaceEmoji, emoji: publication.planet?.emoji || "🪐" };
  if (updates.title || updates.description || Object.hasOwn(updates, "ownerWelcomeNote") || updates.pricing || planetFaceEmoji || Object.hasOwn(updates, "commentsEnabled") || Object.hasOwn(updates, "firstMonthOfferEnabled") || Object.hasOwn(updates, "directAccessIncluded") || Object.hasOwn(updates, "directAccessIncludedReplies") || Object.hasOwn(updates, "allowDownload") || Object.hasOwn(updates, "captionsEnabled") || Object.hasOwn(updates, "includedInWorld") || Object.hasOwn(updates, "taggedPeople")) updateSnapshotMetadata(publication, snapshotUpdates);
  await publication.save();
  if (Object.hasOwn(updates, "includedInWorld")) await syncExperienceWithPremiumWorld(req.user._id, publication._id, updates.includedInWorld, premiumWorld);
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 200, "World updated", await serializeWorldManagement(publication, req.user));
});
export const uploadWorldCover = asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError(400, "Cover image or video is required");
  let publication = await ownerWorld(req.user._id, req.params.id);
  publication = await startWorldRevisionIfPublished(req.user._id, publication);
  const mediaType = String(req.file.mimetype || "").startsWith("video/") ? "VIDEO" : "IMAGE";
  const uploaded = await uploadPublicationFile({ file: req.file, creatorId: req.user._id, publicationId: publication._id, chapterId: "root", blockId: "cover", mediaType, coverCrop: req.body.coverCrop, coverTrim: req.body.coverTrim });
  if (mediaType === "VIDEO" && Number(uploaded.duration) > 30.1) {
    await deletePublicationFile(uploaded).catch(() => {});
    throw new ApiError(400, "World cover videos must be 30 seconds or shorter");
  }
  const trusted = await verifyPublicationAsset({ assetId: uploaded.assetId, creatorId: req.user._id, publicationId: publication._id, chapterId: "root", blockId: "cover", mediaType });
  publication.coverMedia = trusted;
  publication.statusVersion += 1;
  updateSnapshotMetadata(publication, { coverMedia: trusted });
  await publication.save();
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 201, "World cover updated", await serializeWorldManagement(publication, req.user));
});
export const removeWorldCover = asyncHandler(async (req, res) => {
  let publication = await ownerWorld(req.user._id, req.params.id);
  publication = await startWorldRevisionIfPublished(req.user._id, publication);
  const media = publication.coverMedia;
  publication.coverMedia = undefined;
  publication.statusVersion += 1;
  updateSnapshotMetadata(publication, { coverMedia: null });
  await publication.save();
  if (media) await deletePublicationFile(media).catch(() => {});
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 200, "World cover removed", await serializeWorldManagement(publication, req.user));
});
export const uploadWorldWelcomeVoice = asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError(400, "Voice recording is required");
  if (!String(req.file.mimetype || "").startsWith("audio/")) throw new ApiError(400, "Choose an audio recording");
  let publication = await ownerWorld(req.user._id, req.params.id);
  publication = await startWorldRevisionIfPublished(req.user._id, publication);
  const uploaded = await uploadPublicationFile({ file: req.file, creatorId: req.user._id, publicationId: publication._id, chapterId: "root", blockId: "welcome-voice", mediaType: "VOICE" });
  if (Number(uploaded.duration || 0) > 120.1) {
    await deletePublicationFile(uploaded).catch(() => {});
    throw new ApiError(400, "Voice hello must be 2 minutes or shorter");
  }
  const trusted = await verifyPublicationAsset({ assetId: uploaded.assetId, creatorId: req.user._id, publicationId: publication._id, chapterId: "root", blockId: "welcome-voice", mediaType: "VOICE" });
  const previous = publication.worldWelcomeVoiceMedia?.toObject?.() || publication.worldWelcomeVoiceMedia;
  publication.worldWelcomeVoiceMedia = trusted;
  publication.statusVersion += 1;
  updateSnapshotMetadata(publication, { worldWelcomeVoiceMedia: trusted });
  await publication.save();
  if (previous?.assetId && previous.assetId !== trusted.assetId) await deletePublicationFile(previous).catch(() => {});
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 201, "Welcome voice added", await serializeWorldManagement(publication, req.user));
});
export const removeWorldWelcomeVoice = asyncHandler(async (req, res) => {
  let publication = await ownerWorld(req.user._id, req.params.id);
  publication = await startWorldRevisionIfPublished(req.user._id, publication);
  const previous = publication.worldWelcomeVoiceMedia?.toObject?.() || publication.worldWelcomeVoiceMedia;
  publication.worldWelcomeVoiceMedia = undefined;
  publication.statusVersion += 1;
  updateSnapshotMetadata(publication, { worldWelcomeVoiceMedia: null });
  await publication.save();
  if (previous?.assetId) await deletePublicationFile(previous).catch(() => {});
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 200, "Welcome voice removed", await serializeWorldManagement(publication, req.user));
});
export const uploadWorldStoryPreview = asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError(400, "Story image is required");
  let publication = await ownerWorld(req.user._id, req.params.id);
  publication = await startWorldRevisionIfPublished(req.user._id, publication);
  const mediaType = String(req.file.mimetype || "").startsWith("video/") ? "VIDEO" : "IMAGE";
  if (mediaType !== "IMAGE") throw new ApiError(400, "World stories currently support images");

  const storyChapters = await Chapter.find({ publication: publication._id }).select("blocks").lean();
  const existingStoryCount = storyChapters.reduce((total, item) => total + (item.blocks || []).filter((block) => block.metadata?.storyPreview && block.media?.secureUrl).length, 0);
  if (existingStoryCount >= 3) throw new ApiError(409, "Worlds can show up to 3 preview stories");

  let chapter = await Chapter.findOne({ publication: publication._id, isPreview: true }).sort({ order: 1 });
  if (!chapter) {
    const count = await Chapter.countDocuments({ publication: publication._id });
    chapter = await Chapter.create({
      publication: publication._id,
      stableChapterId: crypto.randomUUID(),
      order: count,
      title: "Chapter 1",
      isPreview: true,
      releaseMode: "IMMEDIATE",
      blocks: [],
    });
  }

  const blockId = crypto.randomUUID();
  const uploaded = await uploadPublicationFile({ file: req.file, creatorId: req.user._id, publicationId: publication._id, chapterId: chapter.stableChapterId, blockId, mediaType });
  const trusted = await verifyPublicationAsset({ assetId: uploaded.assetId, creatorId: req.user._id, publicationId: publication._id, chapterId: chapter.stableChapterId, blockId, mediaType });
  let editorMetadata = {};
  try {
    editorMetadata = JSON.parse(String(req.body.editorMetadata || "{}"));
  } catch {
    throw new ApiError(400, "Story editor data is invalid");
  }
  chapter.blocks.push({
    id: blockId,
    media: trusted,
    metadata: { createdAt: new Date().toISOString(), caption: String(req.body.caption || "").slice(0, 300), editorMetadata, label: String(req.body.label || `Story ${existingStoryCount + 1}`).slice(0, 120), storyPreview: true },
    order: chapter.blocks.length,
    text: "",
    type: "IMAGE",
  });
  chapter.draftVersion += 1;
  await chapter.save();

  publication.statusVersion += 1;
  publication.draftVersion += 1;
  upsertSnapshotChapter(publication, chapter);
  await publication.save();
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 201, "World story added", await serializeWorldManagement(publication, req.user));
});
export const removeWorldStoryPreview = asyncHandler(async (req, res) => {
  let publication = await ownerWorld(req.user._id, req.params.id);
  publication = await startWorldRevisionIfPublished(req.user._id, publication);
  const chapter = await Chapter.findOne({ publication: publication._id, stableChapterId: req.params.chapterId });
  if (!chapter) throw new ApiError(404, "World story chapter not found");
  const blockIndex = (chapter.blocks || []).findIndex((block) => String(block.id) === String(req.params.blockId) && block.metadata?.storyPreview);
  if (blockIndex < 0) throw new ApiError(404, "World story not found");

  const [removed] = chapter.blocks.splice(blockIndex, 1);
  chapter.blocks.forEach((block, order) => { block.order = order; });
  chapter.draftVersion += 1;
  await chapter.save();

  publication.statusVersion += 1;
  publication.draftVersion += 1;
  upsertSnapshotChapter(publication, chapter);
  await publication.save();
  await deletePublicationFile(removed.media).catch(() => {});
  await attachEntityMetadata(publication, req.user);
  return sendResponse(res, 200, "World story removed", await serializeWorldManagement(publication, req.user));
});
export const includeWorldExperience = asyncHandler(async (req, res) => {
  let publication = await ownerWorld(req.user._id, req.params.id);
  publication = await startWorldRevisionIfPublished(req.user._id, publication);
  ensurePublicationId(req.params.experienceId);
  const experience = await Publication.findOne({ _id: req.params.experienceId, creator: req.user._id, kind: "SEEN", "pricing.mode": "ONE_TIME", status: { $ne: "REMOVED" } }).select("+submittedSnapshot");
  if (!experience) throw new ApiError(404, "Paid Seen not found");
  if (publication.includedExperienceIds.map(String).includes(String(experience._id))) throw new ApiError(409, "Paid Seen is already included");
  publication.includedExperienceIds.push(experience._id);
  publication.statusVersion += 1;
  updateSnapshotMetadata(publication, { includedExperienceIds: publication.includedExperienceIds });
  await publication.save();
  experience.includedInWorld = true;
  experience.statusVersion += 1;
  updateSnapshotMetadata(experience, { includedInWorld: true });
  await experience.save();
  return sendResponse(res, 200, "Paid Seen included", await serializeWorldManagement(publication, req.user));
});
export const removeWorldExperience = asyncHandler(async (req, res) => {
  let publication = await ownerWorld(req.user._id, req.params.id);
  publication = await startWorldRevisionIfPublished(req.user._id, publication);
  ensurePublicationId(req.params.experienceId);
  publication.includedExperienceIds = publication.includedExperienceIds.filter((item) => String(item) !== String(req.params.experienceId));
  publication.statusVersion += 1;
  updateSnapshotMetadata(publication, { includedExperienceIds: publication.includedExperienceIds });
  await publication.save();
  const experience = await Publication.findOne({ _id: req.params.experienceId, creator: req.user._id, kind: "SEEN", "pricing.mode": "ONE_TIME" }).select("+submittedSnapshot");
  if (experience) {
    experience.includedInWorld = false;
    experience.statusVersion += 1;
    updateSnapshotMetadata(experience, { includedInWorld: false });
    await experience.save();
  }
  return sendResponse(res, 200, "Paid Seen removed", await serializeWorldManagement(publication, req.user));
});
export const openWorldWave = asyncHandler(async (req, res) => {
  const publication = await ownerWorld(req.user._id, req.params.id);
  const previousCapacity = publication.worldSeatCapacity ?? PREMIUM_WORLD_DEFAULT_CAPACITY;
  const waveSize = publication.worldWaveSize || PREMIUM_WORLD_WAVE_SIZE;
  const nextCapacity = previousCapacity + waveSize;
  publication.worldSeatCapacity = nextCapacity;
  publication.worldWaves.push({ openedBy: req.user._id, previousCapacity, nextCapacity });
  publication.statusVersion += 1;
  updateSnapshotMetadata(publication, { worldSeatCapacity: nextCapacity, worldWaveSize: waveSize });
  await publication.save();
  const admission = await admitWorldWaitlist(publication._id);
  return sendResponse(res, 200, "World wave opened", { ...(await serializeWorldManagement(publication, req.user)), admission });
});

export const listWorldModerators = asyncHandler(async (req, res) => {
  const publication = await ownerWorld(req.user._id, req.params.id);
  const moderators = publication.worldModerators?.length
    ? await User.find({ _id: { $in: publication.worldModerators.map((item) => item.user) } }).select("name username avatar isVerified").lean()
    : [];
  return sendResponse(res, 200, "Moderators fetched", {
    moderators: moderators.map(safeUserProfile).filter(Boolean),
    limit: MAX_MODERATORS_PER_EXPERIENCE,
    count: moderators.length,
  });
});

export const listWorldModeratorCandidates = asyncHandler(async (req, res) => {
  const publication = await ownerWorld(req.user._id, req.params.id);
  const excluded = [publication.creator, ...(publication.worldModerators || []).map((item) => item.user)].filter(Boolean);
  const query = String(req.query.q || "").trim();
  const filter = {
    _id: { $nin: excluded },
    role: { $in: ["fan", "creator"] },
    status: "active",
    deletionRequestedAt: null,
  };
  if (query) filter.$or = [
    { name: { $regex: query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
    { username: { $regex: query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } },
  ];
  const candidates = await User.find(filter).select("name username avatar isVerified").sort({ isVerified: -1, name: 1, username: 1 }).limit(24).lean();
  return sendResponse(res, 200, "Moderator candidates fetched", {
    candidates: candidates.map(safeUserProfile).filter(Boolean),
    limit: MAX_MODERATORS_PER_EXPERIENCE,
    remaining: Math.max(0, MAX_MODERATORS_PER_EXPERIENCE - (publication.worldModerators || []).length),
  });
});

export const addWorldModerator = asyncHandler(async (req, res) => {
  const moderatorId = req.body.userId || req.params.userId;
  ensurePublicationId(moderatorId);
  const publication = await ownerWorld(req.user._id, req.params.id);
  if (String(moderatorId) === String(req.user._id)) throw new ApiError(400, "You already own this World");
  if (publication.worldModerators.length >= MAX_MODERATORS_PER_EXPERIENCE) throw new ApiError(409, `An experience can have up to ${MAX_MODERATORS_PER_EXPERIENCE} moderators`);
  if (publication.worldModerators.some((item) => String(item.user) === String(moderatorId))) throw new ApiError(409, "Moderator already added");
  const moderator = await User.findOne({ _id: moderatorId, role: { $in: ["fan", "creator"] }, status: "active" }).select("_id");
  if (!moderator) throw new ApiError(404, "User not found");
  const updated = await Publication.findOneAndUpdate(
    {
      _id: publication._id,
      creator: req.user._id,
      kind: { $in: ["WORLD", "PREMIUM_WORLD", "EXPERIENCE"] },
      "worldModerators.user": { $ne: moderator._id },
      $expr: { $lt: [{ $size: { $ifNull: ["$worldModerators", []] } }, MAX_MODERATORS_PER_EXPERIENCE] },
    },
    { $push: { worldModerators: { user: moderator._id, addedBy: req.user._id, addedAt: new Date() } }, $inc: { statusVersion: 1 } },
    { new: true, runValidators: true },
  ).select("+submittedSnapshot +shareToken");
  if (!updated) {
    const fresh = await ownerWorld(req.user._id, req.params.id);
    if (fresh.worldModerators.some((item) => String(item.user) === String(moderatorId))) throw new ApiError(409, "Moderator already added");
    if (fresh.worldModerators.length >= MAX_MODERATORS_PER_EXPERIENCE) throw new ApiError(409, `An experience can have up to ${MAX_MODERATORS_PER_EXPERIENCE} moderators`);
    throw new ApiError(409, "Moderator could not be added");
  }
  updateSnapshotMetadata(updated, { worldModerators: updated.worldModerators });
  await updated.save();
  const productLabel = updated.kind === "EXPERIENCE" ? "Experience" : "World";
  await Notification.create({
    user: moderator._id,
    type: "publication_moderator_added",
    title: `You were added as a moderator for ${updated.title}`,
    message: `You can now remove spam and comments from this ${productLabel}.`,
    dedupeKey: `publication-moderator-added:${updated._id}:${moderator._id}:${updated.statusVersion}`,
  });
  req.app.get("io")?.to(`user:${moderator._id}`).emit("activity:updated");
  return sendResponse(res, 200, "Moderator added", await serializeWorldManagement(updated, req.user));
});
export const removeWorldModerator = asyncHandler(async (req, res) => {
  const publication = await ownerWorld(req.user._id, req.params.id);
  ensurePublicationId(req.params.userId);
  const before = publication.worldModerators.length;
  publication.worldModerators = publication.worldModerators.filter((item) => String(item.user) !== String(req.params.userId));
  if (publication.worldModerators.length === before) throw new ApiError(404, "Moderator not found for this experience");
  publication.statusVersion += 1;
  updateSnapshotMetadata(publication, { worldModerators: publication.worldModerators });
  await publication.save();
  return sendResponse(res, 200, "Moderator removed", await serializeWorldManagement(publication, req.user));
});
export const createDraft = asyncHandler(async (req, res) => { const publication = await createPublicationDraft(req.user._id, req.body); await publication.populate("series", "name"); await attachEntityMetadata(publication, req.user); return sendResponse(res, 201, "Publication draft created", { publication: ownerView(publication, [], req.user) }); });
export const updateDraft = asyncHandler(async (req, res) => { const publication = await updatePublicationDraft(req.user._id, req.params.id, req.body); await publication.populate("series", "name"); const chapters = await Chapter.find({ publication: publication._id }).sort({ order: 1 }).lean(); await attachEntityMetadata(publication, req.user); return sendResponse(res, 200, "Publication updated", { publication: ownerView(publication, chapters, req.user) }); });
export const listSeenCategories = asyncHandler(async (req, res) => sendResponse(res, 200, "Seen categories fetched", { categories: SEEN_CATEGORIES.map((name) => ({ id: name, name })) }));
export const listMySeries = asyncHandler(async (req, res) => { const items = await PublicationSeries.find({ creator: req.user._id, archivedAt: null }).sort({ isPinned: -1, sortOrder: 1, updatedAt: -1, name: 1 }).lean(); const seens = await Publication.find({ creator: req.user._id, kind: "SEEN", series: { $in: items.map((item) => item._id) }, status: { $ne: "REMOVED" } }).sort({ publishedAt: -1, updatedAt: -1 }).lean(); const bySeries = new Map(); for (const seen of seens) bySeries.set(String(seen.series), [...(bySeries.get(String(seen.series)) || []), seen]); return sendResponse(res, 200, "Series fetched", { items: items.map((item) => serializeSeries(item, bySeries.get(String(item._id)) || [])) }); });
export const createSeries = asyncHandler(async (req, res) => { const name = normalizeSeriesName(req.body.name || req.body.title); if (!name) throw new ApiError(400, "Series name is required"); const normalizedName = normalizeSeriesKey(name); if (await PublicationSeries.exists({ creator: req.user._id, normalizedName, archivedAt: null })) throw new ApiError(409, "You already have a Series with that name"); try { const series = await PublicationSeries.create({ creator: req.user._id, name, normalizedName, description: normalizeSeriesDescription(req.body.description), coverMedia: req.body.coverMedia?.secureUrl ? req.body.coverMedia : undefined }); return sendResponse(res, 201, "Series saved", { series: serializeSeries(series, []) }); } catch (error) { if (error?.code === 11000) throw new ApiError(409, "You already have a Series with that name"); throw error; } });
export const getSeries = asyncHandler(async (req, res) => { ensureSeriesId(req.params.seriesId); const series = await PublicationSeries.findOne({ _id: req.params.seriesId, archivedAt: null }).populate("creator", "name username avatar isVerified status").lean(); if (!series) throw new ApiError(404, "Series not found"); const owner = req.user?._id && String(req.user._id) === String(series.creator?._id || series.creator); const visibility = owner ? {} : await seenVisibilityFilter(req.user || null, [series.creator?._id || series.creator]); const seens = await Publication.find({ ...visibleSeriesSeenFilter(series._id, req.user || null, series), ...visibility }).select("+submittedSnapshot").populate("creator", "name username avatar isVerified status").populate("series", "name").sort({ publishedAt: -1, updatedAt: -1 }).lean(); return sendResponse(res, 200, "Series fetched", { series: { ...serializeSeries(series, seens), owner: series.creator?._id ? { id: String(series.creator._id), name: series.creator.name, username: series.creator.username, avatar: series.creator.avatar || "", verified: Boolean(series.creator.isVerified) } : null, seens: seens.map((item) => serializePublication(item, owner ? req.user : null, { audienceAllowed: true })).filter(Boolean) } }); });
export const updateSeries = asyncHandler(async (req, res) => { const series = await ownerSeries(req.user._id, req.params.seriesId); const set = {}; if (Object.hasOwn(req.body, "name") || Object.hasOwn(req.body, "title")) { const name = normalizeSeriesName(req.body.name || req.body.title); if (!name) throw new ApiError(400, "Series name is required"); const normalizedName = normalizeSeriesKey(name); const duplicate = await PublicationSeries.exists({ _id: { $ne: series._id }, creator: req.user._id, normalizedName, archivedAt: null }); if (duplicate) throw new ApiError(409, "You already have a Series with that name"); set.name = name; set.normalizedName = normalizedName; } if (Object.hasOwn(req.body, "description")) set.description = normalizeSeriesDescription(req.body.description); if (Object.hasOwn(req.body, "coverMedia")) set.coverMedia = req.body.coverMedia?.secureUrl ? req.body.coverMedia : undefined; if (Object.hasOwn(req.body, "isPinned")) set.isPinned = Boolean(req.body.isPinned); const updated = await PublicationSeries.findByIdAndUpdate(series._id, { $set: set }, { new: true, runValidators: true }); return sendResponse(res, 200, "Series updated", { series: serializeSeries(updated, []) }); });
export const deleteSeries = asyncHandler(async (req, res) => { const series = await ownerSeries(req.user._id, req.params.seriesId); await Publication.updateMany({ creator: req.user._id, series: series._id }, { $set: { series: null } }); series.archivedAt = new Date(); await series.save(); return sendResponse(res, 200, "Series deleted. Your Seens remain on your profile.", { id: String(series._id) }); });
export const addSeenToSeries = asyncHandler(async (req, res) => { const series = await ownerSeries(req.user._id, req.params.seriesId); const seen = await ownerSeen(req.user._id, req.params.seenId); if (seen.kind !== "SEEN") throw new ApiError(400, "Only Seens can be added to Series"); seen.series = series._id; await seen.save(); await seen.populate("series", "name"); return sendResponse(res, 200, "Seen moved to Series", { publication: serializePublication(seen, req.user), series: serializeSeries(series, [seen]) }); });
export const removeSeenFromSeries = asyncHandler(async (req, res) => { const series = await ownerSeries(req.user._id, req.params.seriesId); const seen = await ownerSeen(req.user._id, req.params.seenId); if (String(seen.series || "") !== String(series._id)) throw new ApiError(404, "Seen is not in this Series"); seen.series = null; await seen.save(); return sendResponse(res, 200, "Seen removed from Series", { publication: serializePublication(seen, req.user) }); });
export const createChapter = asyncHandler(async (req, res) => sendResponse(res, 201, "Chapter added", { chapter: await addChapter(req.user._id, req.params.id, req.body) }));
export const editChapter = asyncHandler(async (req, res) => sendResponse(res, 200, "Chapter updated", { chapter: await updateChapter(req.user._id, req.params.id, req.params.chapterId, req.body) }));
export const setWorldBonusChapter = asyncHandler(async (req, res) => {
  const statusVersion = Number(req.body.statusVersion);
  if (!Number.isSafeInteger(statusVersion)) throw new ApiError(400, "statusVersion is required");
  const publication = await Publication.findOne({ _id: req.params.id, creator: req.user._id, kind: "SEEN", "pricing.mode": "FREE", status: { $in: ["DRAFT", "PUBLISHED", "CHANGES_REQUESTED"] } });
  if (!publication) throw new ApiError(404, "Editable free Seen not found");
  if (publication.statusVersion !== statusVersion) throw new ApiError(409, "Publication changed while updating the bonus chapter");
  const chapter = await Chapter.findOne({ publication: publication._id, stableChapterId: req.params.chapterId });
  if (!chapter) throw new ApiError(404, "Chapter not found");
  const worldBonus = req.body.worldBonus === true;
  if (Boolean(chapter.worldBonus) === worldBonus) return sendResponse(res, 200, worldBonus ? "World bonus enabled" : "World bonus removed", { chapter });
  const updated = await Publication.findOneAndUpdate({ _id: publication._id, creator: req.user._id, statusVersion }, { $inc: { statusVersion: 1, draftVersion: 1 } }, { new: true });
  if (!updated) throw new ApiError(409, "Publication changed while updating the bonus chapter");
  chapter.worldBonus = worldBonus;
  chapter.draftVersion += 1;
  await chapter.save();
  return sendResponse(res, 200, worldBonus ? "World bonus enabled" : "World bonus removed", { chapter, statusVersion: updated.statusVersion });
});
export const deleteChapter = asyncHandler(async (req, res) => {
  const publication = await Publication.findOne({ _id: req.params.id, creator: req.user._id }).select("kind").lean();
  if (publication?.kind === "EXPERIENCE" && await WorldEntitlement.exists({ publication: publication._id, status: "ACTIVE" }))
    throw new ApiError(409, "Purchased Experience chapters cannot be removed; add a new chapter or revise the existing content instead");
  return sendResponse(res, 200, "Chapter removed", { publication: await removeChapter(req.user._id, req.params.id, req.params.chapterId, req.body) });
});
export const reorder = asyncHandler(async (req, res) => sendResponse(res, 200, "Chapters reordered", { publication: await reorderChapters(req.user._id, req.params.id, req.body) }));
export const submit = asyncHandler(async (req, res) => { const publication = await submitPublication(req.user._id, req.params.id, req.body); void screenOffPlatform({ user: req.user, text: [publication.title, publication.summary, publication.description].filter(Boolean).join("\n"), scope: String(publication.kind).includes("WORLD") ? "WORLD" : "SEEN", surface: String(publication.kind).includes("WORLD") ? "World" : "Seen", target: { publication: publication._id } }); /* B1 */ return sendResponse(res, 200, publication.status === "PENDING_REVIEW" ? "Publication submitted for admin review" : "Publication published", { publication: serializePublication(publication, req.user), aiBonusGranted: publication.$locals?.aiBonusGranted === true }); });
export const resubmit = asyncHandler(async (req, res) => { const publication = await resubmitPublication(req.user._id, req.params.id, req.body); return sendResponse(res, 200, publication.kind === "EXPERIENCE" ? "Experience updated and published" : "Publication resubmitted", { publication: serializePublication(publication, req.user), aiBonusGranted: publication.$locals?.aiBonusGranted === true }); });
export const startRevision = asyncHandler(async (req, res) => sendResponse(res, 200, "Published revision started", { publication: serializePublication(await startPublishedRevision(req.user._id, req.params.id, req.body), req.user) }));
export const cancelRevision = asyncHandler(async (req, res) => sendResponse(res, 200, "Published revision canceled", { publication: serializePublication(await cancelPublishedRevision(req.user._id, req.params.id, req.body), req.user) }));
export const archive = asyncHandler(async (req, res) => sendResponse(res, 200, "Publication archived", { publication: serializePublication(await archivePublication(req.user._id, req.params.id, req.body), req.user) }));
export const restore = asyncHandler(async (req, res) => sendResponse(res, 200, "Experience is back on sale", { publication: serializePublication(await restorePublication(req.user._id, req.params.id, req.body), req.user) }));
export const getExperienceAccessLink = asyncHandler(async (req, res) => { const publication = await ownerWorld(req.user._id, req.params.id); if (publication.kind !== "EXPERIENCE") throw new ApiError(400, "Access links are only available for Experiences"); if (!publication.shareToken) { publication.shareToken = crypto.randomBytes(24).toString("base64url"); await publication.save(); } const requests = await ExperienceAccessRequest.find({ publication: publication._id }).sort({ createdAt: -1 }).populate("requester", "name username avatar isVerified").lean(); return sendResponse(res, 200, "Experience access link fetched", { url: `${String(env.clientUrl || "").replace(/\/+$/u, "")}/experience/${publication._id}?access=${encodeURIComponent(publication.shareToken)}`, requests: requests.map((item) => ({ id: String(item._id), status: item.status, createdAt: item.createdAt, requester: safeUserProfile(item.requester) })) }); });
export const requestExperienceAccess = asyncHandler(async (req, res) => { const publication = await Publication.findOne({ _id: req.params.id, kind: "EXPERIENCE", status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] }, publishedSnapshot: { $exists: true } }).select("+shareToken"); if (!publication || !req.body.token || String(publication.shareToken) !== String(req.body.token)) throw new ApiError(404, "Access link is invalid"); if (String(publication.creator) === String(req.user._id)) throw new ApiError(400, "You own this Experience"); const existing = await ExperienceAccessRequest.findOne({ publication: publication._id, requester: req.user._id }); if (existing?.status === "APPROVED") return sendResponse(res, 200, "You already have permanent access", { request: { id: String(existing._id), status: existing.status } }); if (existing?.status === "PENDING") return sendResponse(res, 200, "Access request is already pending", { request: { id: String(existing._id), status: existing.status } }); const request = await ExperienceAccessRequest.findOneAndUpdate({ publication: publication._id, requester: req.user._id }, { $setOnInsert: { creator: publication.creator }, $set: { status: "PENDING", decidedAt: null } }, { upsert: true, new: true, runValidators: true }); return sendResponse(res, 200, "Access request sent", { request: { id: String(request._id), status: request.status } }); });
export const decideExperienceAccess = asyncHandler(async (req, res) => { const publication = await ownerWorld(req.user._id, req.params.id); if (publication.kind !== "EXPERIENCE") throw new ApiError(400, "Access requests are only available for Experiences"); const status = req.body.approved === true ? "APPROVED" : "REJECTED"; const request = await ExperienceAccessRequest.findOneAndUpdate({ _id: req.params.requestId, publication: publication._id, creator: req.user._id }, { $set: { status, decidedAt: new Date() } }, { new: true }); if (!request) throw new ApiError(404, "Access request not found"); return sendResponse(res, 200, status === "APPROVED" ? "Permanent Experience access granted" : "Access request declined", { request: { id: String(request._id), status } }); });
export const pinSeen = asyncHandler(async (req, res) => sendResponse(res, 200, req.body.pinned ? "Seen pinned" : "Seen unpinned", { publication: serializePublication(await toggleSeenPinned(req.user._id, req.params.id, req.body), req.user) }));
export const setCommentsEnabled = asyncHandler(async (req, res) => {
  const publication = await Publication.findOneAndUpdate({ _id: req.params.id, creator: req.user._id }, { $set: { commentsEnabled: req.body.enabled !== false } }, { new: true });
  if (!publication) throw new ApiError(404, "Publication not found");
  return sendResponse(res, 200, publication.commentsEnabled ? "Comments enabled" : "Comments disabled", { commentsEnabled: publication.commentsEnabled });
});
export const removeSeen = asyncHandler(async (req, res) => { await deleteSeenPublication(req.user._id, req.params.id, req.body); return sendResponse(res, 200, "Seen deleted", { id: req.params.id }); });
export const removePlanet = asyncHandler(async (req, res) => { await deletePlanet(req.user._id, req.params.id, req.body); return sendResponse(res, 200, "Planet deleted", { id: req.params.id }); });
export const getSeenInsights = asyncHandler(async (req, res) => {
  const publication = await Publication.findOne({ _id: req.params.id, creator: req.user._id });
  if (!publication) throw new ApiError(404, "Publication not found");
  const sevenDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
  sevenDaysAgo.setHours(0, 0, 0, 0);
  const fourteenDaysAgo = new Date(sevenDaysAgo);
  fourteenDaysAgo.setDate(fourteenDaysAgo.getDate() - 7);
  const viewEventTypes = ["CONTENT_OPENED", "CONTENT_VIEW", "SEEN_VIEW"];
  const [engagementRows, uniqueViewers, analyticsRows, dailyViews, engagementDailyViews, comparisonRows, engagementComparisonRows, sourceRows, revenueRows, ownerCount, starsPerUsd] = await Promise.all([
    SeenEngagement.aggregate([{ $match: { publication: publication._id } }, { $group: { _id: "$type", count: { $sum: 1 } } }]),
    SeenEngagement.distinct("user", { publication: publication._id }),
    AnalyticsEvent.aggregate([
      { $match: { entityId: String(publication._id), eventType: { $in: ["CONTENT_IMPRESSION", "CONTENT_OPENED", "CONTENT_VIEW", "SEEN_VIEW"] } } },
      { $group: { _id: "$eventType", count: { $sum: 1 }, users: { $addToSet: "$userId" } } },
    ]),
    AnalyticsEvent.aggregate([{ $match: { entityId: String(publication._id), eventType: { $in: viewEventTypes }, createdAt: { $gte: sevenDaysAgo } } }, { $group: { _id: { $dateToString: { date: "$createdAt", format: "%Y-%m-%d" } }, value: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    SeenEngagement.aggregate([{ $match: { publication: publication._id, createdAt: { $gte: sevenDaysAgo } } }, { $group: { _id: { $dateToString: { date: "$createdAt", format: "%Y-%m-%d" } }, value: { $sum: 1 } } }, { $sort: { _id: 1 } }]),
    AnalyticsEvent.aggregate([{ $match: { entityId: String(publication._id), eventType: { $in: viewEventTypes }, createdAt: { $gte: fourteenDaysAgo } } }, { $group: { _id: { $cond: [{ $gte: ["$createdAt", sevenDaysAgo] }, "current", "previous"] }, value: { $sum: 1 } } }]),
    SeenEngagement.aggregate([{ $match: { publication: publication._id, createdAt: { $gte: fourteenDaysAgo } } }, { $group: { _id: { $cond: [{ $gte: ["$createdAt", sevenDaysAgo] }, "current", "previous"] }, value: { $sum: 1 } } }]),
    AnalyticsEvent.aggregate([{ $match: { entityId: String(publication._id), eventType: { $in: viewEventTypes } } }, { $group: { _id: { $toLower: { $ifNull: ["$source", ""] } }, value: { $sum: 1 } } }]),
    StarsLedgerEntry.aggregate([{ $match: { accountUser: req.user._id, publication: publication._id, entryType: { $in: ["WORLD_CREATOR_EARNING", "CREATOR_EARNING_REVERSAL"] } } }, { $group: { _id: null, stars: { $sum: "$signedAmount" } } }]),
    WorldEntitlement.countDocuments({ publication: publication._id, status: "ACTIVE" }),
    getStarExchangeRate(),
  ]);
  const engagement = Object.fromEntries(engagementRows.map((row) => [row._id, row.count]));
  const analytics = Object.fromEntries(analyticsRows.map((row) => [row._id, { count: row.count, uniqueUsers: row.users.length }]));
  const opens = (analytics.CONTENT_OPENED?.count || 0) + (analytics.CONTENT_VIEW?.count || 0) + (analytics.SEEN_VIEW?.count || 0);
  const engagementViews = (engagement.WALKED || 0) + (engagement.REACTION || 0) + (engagement.COMMENT || 0) + (engagement.SHARE || 0) + (engagement.SAVE || 0);
  const comparisonSource = opens ? comparisonRows : engagementComparisonRows;
  const comparison = Object.fromEntries(comparisonSource.map((row) => [row._id, row.value]));
  const currentWeekViews = Number(comparison.current || 0);
  const previousWeekViews = Number(comparison.previous || 0);
  const weekChangePercent = previousWeekViews > 0 ? Math.round(((currentWeekViews - previousWeekViews) / previousWeekViews) * 100) : null;
  const analyticsSourceCounts = sourceRows.reduce((result, row) => {
    const source = String(row._id || "");
    const bucket = source === "profile" ? "profile" : source.includes("repost") ? "reposts" : "feed";
    result[bucket] += Number(row.value || 0);
    return result;
  }, { feed: 0, profile: 0, reposts: 0 });
  const analyticsSourceTotal = Object.values(analyticsSourceCounts).reduce((sum, value) => sum + value, 0);
  const sourceCounts = analyticsSourceTotal ? analyticsSourceCounts : {
    feed: Math.max(0, engagementViews - Number(engagement.WALKED || 0) - Number(engagement.SHARE || 0)),
    profile: Number(engagement.WALKED || 0),
    reposts: Number(engagement.SHARE || 0),
  };
  const sourceTotal = Object.values(sourceCounts).reduce((sum, value) => sum + value, 0);
  const trafficSources = Object.entries(sourceCounts).map(([source, count]) => ({ source, count, percent: sourceTotal ? Math.round((count / sourceTotal) * 100) : 0 }));
  const resolvedDailyViews = opens ? dailyViews : engagementDailyViews;
  const todayKey = new Date().toISOString().slice(0, 10);
  return sendResponse(res, 200, "Seen insights fetched", {
    insights: {
      seenId: String(publication._id),
      views: engagementViews,
      uniqueViewers: uniqueViewers.length,
      saves: engagement.SAVE || 0,
      shares: Number(publication.privateShareCount || 0),
      comments: engagement.COMMENT || 0,
      reactions: engagement.REACTION || 0,
      walked: engagement.WALKED || 0,
      impressions: analytics.CONTENT_IMPRESSION?.count || 0,
      opens,
      totalViews: opens || engagementViews,
      todayViews: Number(resolvedDailyViews.find((row) => row._id === todayKey)?.value || 0),
      weekChangePercent,
      readToEndPercent: null,
      trafficSources,
      uniqueImpressionViewers: analytics.CONTENT_IMPRESSION?.uniqueUsers || 0,
      dailyViews: resolvedDailyViews,
      ownerCount,
      revenueStars: Number(revenueRows[0]?.stars || 0),
      revenueUsd: Number(revenueRows[0]?.stars || 0) / starsPerUsd,
      priceStars: Number(publication.pricing?.starsAmount || 0),
    },
  });
});
export const uploadMedia = asyncHandler(async (req, res) => { if (!req.file) throw new ApiError(400, "Media file is required"); const publication = await Publication.findOne({ _id: req.params.id, creator: req.user._id, status: { $in: ["DRAFT", "CHANGES_REQUESTED"] } }); if (!publication) throw new ApiError(404, "Editable publication not found"); const purpose = String(req.body.purpose || "BLOCK").toUpperCase(); const mediaType = purpose === "COVER" ? (String(req.file.mimetype || "").startsWith("video/") ? "VIDEO" : "IMAGE") : req.body.mediaType; const chapterId = purpose === "BLOCK" ? req.body.chapterId : "root"; const blockId = purpose === "BLOCK" ? req.body.blockId : purpose.toLowerCase(); if (!chapterId || !blockId) throw new ApiError(400, "chapterId and blockId are required for block media"); const uploaded = await uploadPublicationFile({ file: req.file, creatorId: req.user._id, publicationId: publication._id, chapterId, blockId, mediaType }); const duration = Number(uploaded.duration); const rejectUploaded = async (message) => { await deletePublicationFile(uploaded).catch(() => {}); throw new ApiError(400, message); }; if (purpose === "BLOCK" && publication.kind === "SEEN" && mediaType === "VIDEO") { const limit = publication.pricing?.mode === "ONE_TIME" ? 120 : 60; if (duration > limit + 0.1) await rejectUploaded(`${publication.pricing?.mode === "ONE_TIME" ? "Paid" : "Free"} Seen chapter videos must be ${limit} seconds or shorter`); } if (purpose === "BLOCK" && publication.kind === "EXPERIENCE" && mediaType === "VIDEO" && duration > 30.1) await rejectUploaded("Experience preview videos must be 30 seconds or shorter"); if (purpose === "COVER" && mediaType === "VIDEO" && publication.kind === "SEEN" && (duration < 5 || duration > 15.1)) await rejectUploaded("Seen cover videos must be 5 to 15 seconds"); if (purpose === "COVER" && mediaType === "VIDEO" && publication.kind !== "SEEN" && (duration < 15 || duration > 30)) await rejectUploaded("Planet preview video must be 15 to 30 seconds"); if (!["COVER", "INTRO"].includes(purpose)) return sendResponse(res, 201, "Publication media uploaded", uploaded); const statusVersion = Number(req.body.statusVersion); if (!Number.isSafeInteger(statusVersion)) throw new ApiError(400, "statusVersion is required"); const trusted = await verifyPublicationAsset({ assetId: uploaded.assetId, creatorId: req.user._id, publicationId: publication._id, chapterId, blockId, mediaType }); const field = purpose === "COVER" ? "coverMedia" : "introMedia"; const updated = await Publication.findOneAndUpdate({ _id: publication._id, creator: req.user._id, status: { $in: ["DRAFT", "CHANGES_REQUESTED"] } }, { $set: { [field]: trusted }, $inc: { statusVersion: 1, draftVersion: 1 } }, { new: true }); if (!updated) { await deletePublicationFile(uploaded).catch(() => {}); throw new ApiError(409, "Publication is no longer editable"); } return sendResponse(res, 201, `${purpose.toLowerCase()} media attached`, { assetId: uploaded.assetId, publication: { id: updated._id, statusVersion: updated.statusVersion, draftVersion: updated.draftVersion, [field]: trusted } }); });
export const removeMedia = asyncHandler(async (req, res) => {
  const purpose = String(req.params.purpose || "").toUpperCase();
  if (!["COVER", "INTRO"].includes(purpose)) throw new ApiError(400, "Unsupported publication media purpose");
  const field = purpose === "COVER" ? "coverMedia" : "introMedia";
  const statusVersion = Number(req.body.statusVersion);
  if (!Number.isSafeInteger(statusVersion)) throw new ApiError(400, "statusVersion is required");
  const publication = await Publication.findOne({ _id: req.params.id, creator: req.user._id, status: { $in: ["DRAFT", "CHANGES_REQUESTED"] } });
  if (!publication) throw new ApiError(404, "Editable publication not found");
  const media = publication[field];
  const updated = await Publication.findOneAndUpdate({ _id: publication._id, creator: req.user._id, status: publication.status, statusVersion }, { $unset: { [field]: 1 }, $inc: { statusVersion: 1, draftVersion: 1 } }, { new: true });
  if (!updated) throw new ApiError(409, "Publication changed while removing media");
  if (!publishedSnapshotUsesMedia(publication.publishedSnapshot, media?.assetId)) await deletePublicationFile(media).catch(() => {});
  return sendResponse(res, 200, `${purpose.toLowerCase()} media removed`, { publication: { id: updated._id, statusVersion: updated.statusVersion, draftVersion: updated.draftVersion } });
});
export const listPublishedSeens = asyncHandler(async (req, res) => {
  // Start global moderation lookup immediately; it is independent of the
  // viewer-specific audience/block checks assembled below.
  const exclusionsPromise = req.query.tab === "friends" ? getRecommendationExclusions() : getDiscoveryExclusions(); // B2: limited reach stays for followers
  const paging = page(req);
  // The scrolling web feed needs the card/chapter payload immediately. Rich
  // recommendation decorations are useful elsewhere but must not hold first
  // paint behind several additional database rounds.
  const fastFeed = String(req.query.fast || "") === "1";
  const filter = { kind: "SEEN", status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] }, publishedSnapshot: { $exists: true } };
  const requestedCategory = String(req.query.category || "").trim();
  if (requestedCategory) {
    const category = SEEN_CATEGORIES.find((item) => item.toLowerCase() === requestedCategory.toLowerCase());
    if (!category) throw new ApiError(400, "Unsupported Seen category");
    filter["publishedSnapshot.metadata.category"] = category;
  }
  let candidateCreatorIds = [];
  if (req.query.creator) {
    candidateCreatorIds = [req.query.creator];
    filter.creator = req.query.creator;
  } else if (req.query.tab === "friends" && req.user?._id) {
    const following = await ProfileRelationship.find({ actor: req.user._id, type: "FOLLOW" }).select("target").lean();
    candidateCreatorIds = following.map((item) => item.target);
    filter.creator = { $in: candidateCreatorIds };
  } else if (req.query.tab === "friends") {
    filter.creator = { $in: [] };
  }
  // Feed/discovery placement must reflect the version readers actually receive,
  // not an unpublished creator revision that may currently be in progress.
  if (!req.query.creator) filter["publishedSnapshot.metadata.pricing.mode"] = "FREE";
  const visibilityPromise = seenVisibilityFilter(req.user || null, candidateCreatorIds);
  const blocksPromise = req.user?._id
    ? UserBlock.find({ $or: [{ blocker: req.user._id }, { blocked: req.user._id }] }).select("blocker blocked").lean()
    : Promise.resolve([]);
  const preferencesPromise = req.user?._id
    ? PublicationPreference.find({ user: req.user._id, type: { $in: ["HIDDEN_SEEN", "MUTED_CREATOR"] } }).select("publication creator type").lean()
    : Promise.resolve([]);
  const [exclusions, visibilityFilter, blocks, preferences] = await Promise.all([
    exclusionsPromise,
    visibilityPromise,
    blocksPromise,
    preferencesPromise,
  ]);
  Object.assign(filter, visibilityFilter);
  if (req.user?._id) {
    const blockedCreatorIds = blocks.map((block) => String(block.blocker) === String(req.user._id) ? block.blocked : block.blocker);
    const mutedCreatorIds = preferences.filter((item) => item.type === "MUTED_CREATOR" && item.creator).map((item) => item.creator);
    const hiddenPublicationIds = preferences.filter((item) => item.type === "HIDDEN_SEEN" && item.publication).map((item) => item.publication);
    const excludedCreatorIds = [...blockedCreatorIds, ...mutedCreatorIds];
    if (excludedCreatorIds.length) {
      filter.creator = filter.creator && "$in" in filter.creator
        ? { ...filter.creator, $nin: excludedCreatorIds }
        : { $nin: excludedCreatorIds };
    }
    if (hiddenPublicationIds.length) filter._id = { $nin: hiddenPublicationIds };
  }
  if (!req.query.creator) {
    filter.$and = [...(filter.$and || []), { _id: { $nin: [...exclusions.items] }, creator: { $nin: [...exclusions.accounts] } }];
  }
  const rankedFeed = req.query.recommend === "1" && req.user?._id && !req.query.creator && req.query.tab !== "friends";
  const recommendationConfig = !rankedFeed && !fastFeed && req.user?._id && !req.query.creator ? await getActiveRecommendationConfig() : null;
  let rankedPage = null;
  if (rankedFeed) filter.publishedAt = { $lte: feedCutoff(req) };
  if (rankedFeed) {
    rankedPage = await recommendationFeedPage({ req, surface: "SEEN", page: paging.page, limit: paging.limit, loadCandidates: async (skip, limit) => {
      const rows = await Publication.find(filter).select("creator publishedAt publishedSnapshot.metadata.category publishedSnapshot.metadata.tags publishedSnapshot.metadata.language").sort({ publishedAt: -1, _id: -1 }).skip(skip).limit(limit).populate("creator", "avatar").lean();
      return rows.map(row => ({ ...row, ...row.publishedSnapshot?.metadata }));
    } });
  }
  // The configured recommendation pool can be much larger than a feed page.
  // Every candidate below is enriched with chapters, signed media, reactions,
  // comments, memberships and paid-Seen links, so loading the full pool blocks
  // the mobile feed before its first card can render. Two pages (with a small
  // floor) preserve enough ranking variety without doing unbounded first-load
  // work.
  const configuredCandidateLimit = recommendationConfig?.config.rules.candidateLimit || paging.limit;
  const candidateLimit = recommendationConfig
    ? Math.min(configuredCandidateLimit, Math.max(24, paging.limit * 2))
    : paging.limit;
  const hydrateFilter = rankedPage ? { $and: [filter, { _id: { $in: rankedPage.entries.map(item => item.id) } }] } : filter;
  const items = await Publication.find(hydrateFilter).sort({ publishedAt: -1, _id: -1 }).skip(rankedPage || recommendationConfig ? 0 : (paging.page - 1) * paging.limit).limit(rankedPage ? paging.limit : candidateLimit).populate("creator", "name username avatar isVerified activeStatus").populate("series", "name").lean();
  if (!fastFeed) await attachEntityMetadata(items, req.user || null);
  const publicationIds = items.map((item) => item._id);
  const creatorIds = [...new Set(items.map((item) => String(item.creator?._id || item.creator)).filter(Boolean))];
  const [engagementRows, reactionRows, reactionPreviewRows, viewerRows, profileRows, commentRows, premiumWorldRows, activeMembershipRows] = await Promise.all([
    publicationIds.length ? SeenEngagement.aggregate([{ $match: { publication: { $in: publicationIds } } }, { $group: { _id: { publication: "$publication", type: "$type" }, count: { $sum: 1 } } }]) : [],
    publicationIds.length ? SeenEngagement.aggregate([{ $match: { publication: { $in: publicationIds }, type: "REACTION" } }, { $group: { _id: { publication: "$publication", reaction: { $ifNull: ["$reaction", "LIKE"] } }, count: { $sum: 1 } } }]) : [],
    !fastFeed && publicationIds.length ? SeenEngagement.find({ publication: { $in: publicationIds }, type: "REACTION", actorAccountType: { $ne: "TEST" } }).sort({ updatedAt: -1, _id: -1 }).populate("user", "name username avatar isVerified").lean() : [],
    req.user?._id && publicationIds.length ? SeenEngagement.find({ publication: { $in: publicationIds }, user: req.user._id, type: { $in: ["REACTION", "SHARE", "SAVE"] } }).lean() : [],
    !fastFeed && creatorIds.length ? CreatorProfile.find({ user: { $in: creatorIds } }).select("user city country orbitStatus").lean() : [],
    !fastFeed && publicationIds.length ? SeenEngagement.find({ publication: { $in: publicationIds }, type: "COMMENT" }).sort({ createdAt: -1 }).limit(100).populate("user", "name username avatar").lean() : [],
    !fastFeed && creatorIds.length ? Publication.find({ creator: { $in: creatorIds }, kind: "PREMIUM_WORLD", status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] }, publishedSnapshot: { $exists: true } }).select("creator title pricing firstMonthOfferEnabled includedExperienceIds publishedSnapshot.metadata.title publishedSnapshot.metadata.pricing publishedSnapshot.metadata.firstMonthOfferEnabled publishedSnapshot.metadata.includedExperienceIds").lean() : [],
    !fastFeed && req.user?._id && creatorIds.length ? PremiumMembership.find({ user: req.user._id, creator: { $in: creatorIds }, status: { $in: ["ACTIVE", "CANCEL_AT_PERIOD_END"] }, currentPeriodEnd: { $gt: new Date() } }).select("creator").lean() : [],
  ]);
  const premiumWorldByCreator = new Map(premiumWorldRows.map((world) => [String(world.creator), world]));
  const activeWorldCreators = new Set(activeMembershipRows.map((membership) => String(membership.creator)));
  const profileByUser = new Map(profileRows.map((item) => [String(item.user), item]));
  const engagementByPublication = new Map();
  for (const row of engagementRows) {
    const key = String(row._id.publication);
    const current = engagementByPublication.get(key) || {};
    current[row._id.type] = row.count;
    engagementByPublication.set(key, current);
  }
  const reactionsByPublication = new Map();
  for (const row of sortSeenReactionRows(reactionRows)) {
    const key = String(row._id.publication);
    const current = reactionsByPublication.get(key) || { reactionBreakdown: {}, topReactions: [] };
    current.reactionBreakdown[row._id.reaction] = row.count;
    current.topReactions.push(row._id.reaction);
    reactionsByPublication.set(key, current);
  }
  const reactorPreviewsByPublication = new Map();
  for (const row of reactionPreviewRows.sort((first, second) => Number(String(second.user?._id || second.user) === String(req.user?._id || "")) - Number(String(first.user?._id || first.user) === String(req.user?._id || "")))) {
    if (!row.user?._id) continue;
    const key = String(row.publication);
    const previews = reactorPreviewsByPublication.get(key) || [];
    if (previews.length >= 2) continue;
    previews.push({ id: String(row.user._id), name: row.user.name || row.user.username || "User", username: row.user.username || "", avatar: row.user.avatar || "", verified: Boolean(row.user.isVerified) });
    reactorPreviewsByPublication.set(key, previews);
  }
  const viewerByPublication = new Map();
  for (const row of viewerRows) {
    const key = String(row.publication);
    const current = viewerByPublication.get(key) || {};
    if (row.type === "REACTION") current.viewerReaction = row.reaction || null;
    if (row.type === "SHARE") current.viewerShared = true;
    if (row.type === "SAVE") current.viewerSaved = true;
    viewerByPublication.set(key, current);
  }
  const previewCommentByPublication = new Map();
  for (const row of commentRows) {
    const key = String(row.publication);
    if (previewCommentByPublication.has(key)) continue;
    previewCommentByPublication.set(key, {
      id: row._id,
      text: row.text,
      createdAt: row.createdAt,
      author: { id: row.user?._id, name: row.user?.name, username: row.user?.username, avatar: row.user?.avatar || "" },
    });
  }
  let itemsWithEngagement = items.map((item) => {
    const itemCreatorId = String(item.creator?._id || item.creator);
    const includedIds = premiumWorldByCreator.get(itemCreatorId)?.publishedSnapshot?.metadata?.includedExperienceIds || premiumWorldByCreator.get(itemCreatorId)?.includedExperienceIds || [];
    const includedInWorld = Boolean(item.includedInWorld || item.publishedSnapshot?.metadata?.includedInWorld || includedIds.some((id) => String(id) === String(item._id)));
    const serialized = serializePublication(item, req.user || null, { audienceAllowed: true, entitlement: activeWorldCreators.has(itemCreatorId) && includedInWorld ? "ACTIVE_PREMIUM_MEMBER" : null });
    if (!serialized) return null;
    const counts = engagementByPublication.get(String(item._id)) || {};
    const reactionSummary = reactionsByPublication.get(String(item._id)) || { reactionBreakdown: {}, topReactions: [] };
    const viewer = viewerByPublication.get(String(item._id)) || {};
    const profile = profileByUser.get(String(item.creator?._id || item.creator)) || {};
    const premiumWorld = premiumWorldByCreator.get(itemCreatorId);
    const worldMetadata = premiumWorld?.publishedSnapshot?.metadata || premiumWorld;
    const regularStars = Number(worldMetadata?.pricing?.starsAmount || 0);
    const firstMonthOfferEnabled = Boolean(worldMetadata?.firstMonthOfferEnabled);
    return {
      ...serialized,
      ...(premiumWorld && serialized.chapters?.some((chapter) => chapter.worldBonus) ? { bonusWorld: { id: String(premiumWorld._id), title: worldMetadata.title || premiumWorld.title || "World", regularStars, firstMonthStars: firstMonthOfferEnabled ? Math.max(1, Math.ceil(regularStars / 2)) : regularStars, firstMonthOfferEnabled } } : {}),
      creator: {
        ...serialized.creator,
        verified: Boolean(item.creator?.isVerified),
        status: item.creator?.activeStatus?.isActive ? item.creator.activeStatus.label : "",
        location: [profile.city, profile.country].filter(Boolean).join(", "),
      },
      engagement: {
        privateShareCount: Number(serialized.privateShareCount || 0),
        reactionCount: counts.REACTION || 0,
        reactionBreakdown: reactionSummary.reactionBreakdown,
        topReactions: reactionSummary.topReactions.slice(0, 3),
        reactorPreviews: reactorPreviewsByPublication.get(String(item._id)) || [],
        commentCount: counts.COMMENT || 0,
        shareCount: counts.SHARE || 0,
        saveCount: counts.SAVE || 0,
        viewCount: (counts.WALKED || 0) + (counts.REACTION || 0) + (counts.COMMENT || 0) + (counts.SHARE || 0) + (counts.SAVE || 0),
        viewerReaction: viewer.viewerReaction || null,
        viewerShared: Boolean(viewer.viewerShared),
        viewerSaved: Boolean(viewer.viewerSaved),
      },
      previewComment: previewCommentByPublication.get(String(item._id)) || null,
    };
  }).filter(Boolean);
  if (recommendationConfig && !req.query.creator && !req.query.category && req.query.tab !== "friends" && recommendationConfig.config.productRules.newWorldPosition > 0) {
    const exposedWorldIds = await recentExposureIds(req.user._id, "SEEN", recommendationConfig.config);
    const worlds = await Publication.find({ kind: { $in: ["WORLD", "PREMIUM_WORLD"] }, status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] }, publishedSnapshot: { $exists: true }, publishedAt: { $gte: new Date(Date.now() - recommendationConfig.config.productRules.newWorldMaxAgeDays * 86400000) }, creator: { $nin: [...exclusions.accounts] }, _id: { $nin: [...exclusions.items] } }).sort({ publishedAt: -1 }).limit(20).populate("creator", "name username avatar isVerified status").lean();
    for (const world of worlds) {
      if (exposedWorldIds.has(String(world._id)) || !world.creator || world.creator.status !== "active" || !(await canAccessPublicationAudience(world, req.user))) continue;
      const blocked = await UserBlock.exists({ $or: [{ blocker: req.user._id, blocked: world.creator._id }, { blocker: world.creator._id, blocked: req.user._id }] });
      const muted = await PublicationPreference.exists({ user: req.user._id, creator: world.creator._id, type: "MUTED_CREATOR" });
      if (blocked || muted) continue;
      const serialized = serializePublication(world, req.user, { audienceAllowed: true });
      if (serialized) itemsWithEngagement.push({ ...serialized, kind: world.kind, publishedAt: world.publishedAt, recommendationType: "NEW_WORLD" });
      break;
    }
  }
  const personalized = recommendationConfig ? await personalizeCandidates({ items: itemsWithEngagement, req, surface: "SEEN" }) : { items: itemsWithEngagement, recommendation: null };
  const hydratedById = new Map(itemsWithEngagement.map(item => [String(item.id || item._id), item]));
  let renderedItems = rankedPage ? rankedPage.entries.flatMap(entry => { const item = hydratedById.get(entry.id); return item ? [{ ...item, recommendation: entry.recommendation }] : []; }) : personalized.items.slice(0, paging.limit);
  if (!fastFeed && !req.query.creator && renderedItems.length) {
    const paidRows = await Publication.find({
      _id: { $nin: [...exclusions.items] },
      creator: { $in: creatorIds },
      kind: "SEEN",
      status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] },
      "publishedSnapshot.metadata.pricing.mode": "ONE_TIME",
      $or: [{ "publishedSnapshot.metadata.visibility": "PUBLIC" }, { "publishedSnapshot.metadata.visibility": { $exists: false } }],
      publishedSnapshot: { $exists: true },
    }).select("creator publishedSnapshot.metadata.title publishedSnapshot.metadata.pricing publishedAt").sort({ publishedAt: -1 }).lean();
    const paidByCreator = new Map();
    paidRows.forEach((item) => { const key = String(item.creator); if (!paidByCreator.has(key)) paidByCreator.set(key, item); });
    const promotedCreators = new Set();
    renderedItems = renderedItems.map((item) => {
      const creatorId = String(item.creator?.id || item.creator?._id || "");
      const paid = paidByCreator.get(creatorId);
      if (!paid || promotedCreators.has(creatorId)) return item;
      promotedCreators.add(creatorId);
      return { ...item, moreFrom: { id: String(paid._id), title: paid.publishedSnapshot?.metadata?.title || "Paid Seen", priceStars: paid.publishedSnapshot?.metadata?.pricing?.starsAmount || 0 } };
    });
  }
  return sendResponse(res, 200, "Published Seens fetched", { items: renderedItems, recommendation: rankedPage?.recommendation || personalized.recommendation, pagination: { ...paging, hasMore: rankedPage ? rankedPage.hasMore : !recommendationConfig && items.length === paging.limit } });
});
export const getPublishedPublication = asyncHandler(async (req, res) => {
  const publication = await Publication.findById(req.params.id).select("+shareToken").populate("creator", "name username avatar isVerified status").populate("series", "name").lean();
  if (publication) await attachEntityMetadata(publication, req.user || null);
  const entitlement = publication ? await publicationEntitlement(publication, req.user || null) : null;
  const audienceAllowed = publication ? await canAccessPublicationAudience(publication, req.user || null, { shareToken: req.query.access || req.query.token }) : false;
  const serialized = publication && serializePublication(publication, req.user || null, { audienceAllowed, entitlement });
  if (!serialized) throw new ApiError(404, "Publication not found");
  if (publication.kind === "SEEN" && serialized.chapters?.some((chapter) => chapter.worldBonus)) {
    const premiumWorld = await Publication.findOne({ creator: publication.creator?._id || publication.creator, kind: "PREMIUM_WORLD", status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] }, publishedSnapshot: { $exists: true } })
      .select("title pricing firstMonthOfferEnabled publishedSnapshot.metadata.title publishedSnapshot.metadata.pricing publishedSnapshot.metadata.firstMonthOfferEnabled")
      .lean();
    if (premiumWorld) {
      const metadata = premiumWorld.publishedSnapshot?.metadata || premiumWorld;
      const regularStars = Number(metadata.pricing?.starsAmount || 0);
      const firstMonthOfferEnabled = Boolean(metadata.firstMonthOfferEnabled);
      serialized.bonusWorld = { id: String(premiumWorld._id), title: metadata.title || premiumWorld.title || "World", regularStars, firstMonthStars: firstMonthOfferEnabled ? Math.max(1, Math.ceil(regularStars / 2)) : regularStars, firstMonthOfferEnabled };
    }
  }
  if (publication.kind === "SEEN" && publication.pricing?.mode === "ONE_TIME") {
    serialized.ownerCount = await WorldEntitlement.countDocuments({ publication: publication._id, status: "ACTIVE" });
  }
  if (publication.kind === "PREMIUM_WORLD") {
    const activeFilter = { premiumPublication: publication._id, status: { $in: ["ACTIVE", "CANCEL_AT_PERIOD_END"] }, currentPeriodEnd: { $gt: new Date() } };
    const viewerMembershipQuery = req.user?._id ? PremiumMembership.findOne({ ...activeFilter, user: req.user._id }).select("status currentPeriodEnd memberNumber starsPerPeriod firstPeriodStars").lean() : null;
    const [memberCount, previewMembers, viewerMembership, circles, includedExperiences] = await Promise.all([
      PremiumMembership.countDocuments(activeFilter),
      PremiumMembership.find(activeFilter).sort({ createdAt: 1 }).limit(4).populate("user", "name username avatar").lean(),
      viewerMembershipQuery,
      GroupConversation.find({ premiumWorld: publication._id, isWorldCircle: true, deletedAt: null }).select("name description members").populate("members", "name username avatar").sort({ createdAt: 1 }).lean(),
      publication.includedExperienceIds?.length ? Publication.find({ _id: { $in: publication.includedExperienceIds }, creator: publication.creator?._id || publication.creator, kind: "SEEN", "pricing.mode": "ONE_TIME", status: { $ne: "REMOVED" } }).select("title summary coverMedia pricing publishedSnapshot.metadata.title publishedSnapshot.metadata.summary publishedSnapshot.metadata.coverMedia publishedSnapshot.metadata.pricing").lean() : [],
    ]);
    const recentCircleMessages = circles.length ? await GroupMessage.aggregate([{ $match: { group: { $in: circles.map((circle) => circle._id) }, createdAt: { $gte: new Date(Date.now() - 5 * 60 * 1000) }, deletedAt: null } }, { $group: { _id: "$group", senders: { $addToSet: "$sender" } } }]) : [];
    const talkingByCircle = new Map(recentCircleMessages.map((row) => [String(row._id), row.senders.length]));
    const regularPrice = Number(publication.publishedSnapshot?.metadata?.pricing?.starsAmount || publication.pricing?.starsAmount || 0);
    const introEnabled = Boolean(publication.publishedSnapshot?.metadata?.firstMonthOfferEnabled ?? publication.firstMonthOfferEnabled);
    const ownerId = publication.creator?._id || publication.creator;
    const isOwner = req.user?._id && String(req.user._id) === String(ownerId);
    serialized.viewer = {
      isOwner: Boolean(isOwner),
      isMember: Boolean(viewerMembership),
      membershipStatus: viewerMembership?.status || null,
      memberNumber: viewerMembership?.memberNumber || null,
      currentPeriodEnd: viewerMembership?.currentPeriodEnd || null,
    };
    serialized.membershipOffer = {
      billingPeriod: "MONTHLY",
      currencyType: "STARS",
      enabled: Boolean(regularPrice),
      firstMonthOfferEnabled: introEnabled,
      introPrice: introEnabled && regularPrice ? Math.max(1, Math.ceil(regularPrice / 2)) : null,
      nextMemberNumber: memberCount + 1,
      regularPrice,
    };
    serialized.members = {
      count: memberCount,
      previewAvatars: previewMembers.map((item) => ({
        avatar: item.user?.avatar || "",
        displayName: item.user?.name || item.user?.username || "",
        id: String(item.user?._id || item.user || ""),
        username: item.user?.username || "",
      })),
    };
    serialized.privateCircles = circles.map((circle) => ({ id: String(circle._id), name: circle.name, description: circle.description || "", memberCount: circle.members.length, talkingNow: talkingByCircle.get(String(circle._id)) || 0, memberPreview: circle.members.slice(0, 3).map((member) => ({ id: String(member._id), name: member.name, username: member.username, avatar: member.avatar || "" })) }));
    serialized.includedExperiences = includedExperiences.map((item) => ({ id: String(item._id), title: item.publishedSnapshot?.metadata?.title || item.title, summary: item.publishedSnapshot?.metadata?.summary || item.summary, coverMedia: item.publishedSnapshot?.metadata?.coverMedia || item.coverMedia || null, pricing: item.publishedSnapshot?.metadata?.pricing || item.pricing }));
  }

  if (publication.kind === "SEEN") {
    const creatorId = publication.creator?._id || publication.creator;
    const sequenceFilter = {
      _id: { $ne: publication._id },
      creator: creatorId,
      kind: "SEEN",
      status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] },
      publishedSnapshot: { $exists: true },
      $or: [{ visibility: "PUBLIC" }, { visibility: { $exists: false } }, { visibility: null }, { visibility: "" }],
    };
    let nextPublication = await Publication.findOne({
      ...sequenceFilter,
      publishedAt: { $lt: publication.publishedAt || publication.createdAt },
    }).sort({ publishedAt: -1 }).populate("creator", "name username avatar isVerified status").lean();
    nextPublication ||= await Publication.findOne(sequenceFilter).sort({ publishedAt: -1 }).populate("creator", "name username avatar isVerified status").lean();
    serialized.nextSeen = nextPublication
      ? serializePublication(nextPublication, req.user || null, { audienceAllowed: true })
      : null;
  }

  return sendResponse(res, 200, "Publication fetched", { publication: serialized });
});

export const downloadSeenPdf = asyncHandler(async (req, res) => {
  ensurePublicationId(req.params.id);
  const publication = await Publication.findOne({ _id: req.params.id, kind: "SEEN", status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] }, publishedSnapshot: { $exists: true } })
    .populate("creator", "name username status")
    .lean();
  if (!publication) throw new ApiError(404, "Seen not found");
  const metadata = publication.publishedSnapshot?.metadata || {};
  if (!metadata.allowDownload) throw new ApiError(403, "PDF download is not enabled for this Seen");
  const audienceAllowed = await canAccessPublicationAudience(publication, req.user, { shareToken: req.query.access || req.query.token });
  if (!audienceAllowed) throw new ApiError(404, "Seen not found");
  const owner = String(publication.creator?._id || publication.creator) === String(req.user._id);
  const admin = req.user.role === "admin";
  if (metadata.pricing?.mode === "ONE_TIME" && !owner && !admin) {
    const entitlement = await WorldEntitlement.exists({ user: req.user._id, publication: publication._id, status: "ACTIVE" });
    if (!entitlement) throw new ApiError(403, "Purchase this Seen to download its PDF copy");
  }
  const pdf = buildSeenPdf({ publication, viewer: req.user });
  const safeTitle = String(metadata.title || "seen").normalize("NFKD").replace(/[^a-z0-9]+/giu, "-").replace(/^-+|-+$/gu, "").slice(0, 80) || "seen";
  res.set({
    "Cache-Control": "private, no-store",
    "Content-Disposition": `attachment; filename="${safeTitle}.pdf"`,
    "Content-Length": String(pdf.length),
    "Content-Type": "application/pdf",
    "X-Content-Type-Options": "nosniff",
  });
  res.send(pdf);
});
