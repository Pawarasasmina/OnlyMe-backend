import { manualPresenceReset } from "../services/presenceService.js";
import { getMonetizationPolicy } from "../services/monetizationService.js";
import { publicWallModerationFilter, wallProfileModerationFilter } from "../services/wallModerationAccess.js";
import mongoose from "mongoose";
import Content from "../models/Content.js";
import { synchronizeIdentityBadge } from "../services/verifiedCreatorService.js";
import { storyAudiencesFor } from "../services/storyAudienceService.js";
import { resolveStorySources } from "../services/storySourceService.js";
import CreatorProfile from "../models/CreatorProfile.js";
import FanProfile from "../models/FanProfile.js";
import User from "../models/User.js";
import UsernameReservation from "../models/UsernameReservation.js";
import Publication from "../models/Publication.js";
import PublicationSeries from "../models/PublicationSeries.js";
import FeedPost from "../models/FeedPost.js";
import DreamGift from "../models/DreamGift.js";
import SeenEngagement from "../models/SeenEngagement.js";
import WallEngagement from "../models/WallEngagement.js";
import WallPost from "../models/WallPost.js";
import ProfileRelationship from "../models/ProfileRelationship.js";
import OrbitSignal from "../models/OrbitSignal.js";
import GroupConversation from "../models/GroupConversation.js";
import MessageReport from "../models/MessageReport.js";
import PremiumMembership from "../models/PremiumMembership.js";
import WorldEntitlement from "../models/WorldEntitlement.js";
import Story from "../models/Story.js";
import StoryEngagement from "../models/StoryEngagement.js";
import Repost from "../models/Repost.js";
import ProfileMedia from "../models/ProfileMedia.js";
import WallShareEngagement from "../models/WallShareEngagement.js";
import { serializeUnifiedProfile } from "../services/unifiedProfileService.js";
import { creatorTypicalReplyHours } from "../services/directAccessService.js";
import { activeIncludedExperienceIds } from "../services/publicationEntitlementService.js";
import { attachEntityMetadata } from "../services/contentEntityService.js";
import { listProfileMediaForUser } from "../services/profileMediaService.js";
import { toggleFollowRelationship } from "../services/profileRelationshipService.js";
import { recordAnalyticsEvent, readAnalyticsSessionId } from "../services/analyticsEventService.js";
import { seenVisibilityFilter, serializePublication } from "../services/publicationAccessService.js";
import { sendSeeYouSignal } from "../services/orbitRecommendationService.js";
import { buildProfileStatusFromPayload, serializeProfileStatus } from "../services/statusService.js";
import ApiError from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendCommentResponse as sendResponse } from "../services/commentBadgeService.js";
import { normalizeReportReason } from "../constants/reportConstants.js";
import { normalizeUsername } from "../validators/profileValidator.js";
import { serializePost } from "./postController.js";
import { engagementForWallPost, engagementForWallShare, serializeWallPost } from "./wallController.js";
import UserBlock from "../models/UserBlock.js";
import { canViewProfileSaved } from "../services/profileSavedVisibility.js";
import { listSavedPostsPage } from "./savedController.js";

const profileModelFor = (owner) => owner.creatorApprovalStatus === "approved" || owner.role === "creator" || ["creator", "business"].includes(owner.profileType) ? CreatorProfile : FanProfile;

async function loadProfile(owner, viewer) {
  await synchronizeIdentityBadge(owner);
  const Model = profileModelFor(owner);
  const publishedFilter = { creator: owner._id, status: { $in: ["PUBLISHED", "published"] } };
  const profileOwner = Boolean(viewer?._id && String(viewer._id) === String(owner._id));
  const seenStatus = { $in: profileOwner ? ["DRAFT", "PENDING_REVIEW", "PUBLISHED", "CHANGES_REQUESTED", "REJECTED"] : ["PUBLISHED", "CHANGES_REQUESTED"] };
  const seenAudienceFilter = await seenVisibilityFilter(viewer || null, [owner._id]);
  const planetStatus = profileOwner ? { $in: ["DRAFT", "PENDING_REVIEW", "CHANGES_REQUESTED", "PUBLISHED"] } : { $in: ["PUBLISHED", "PENDING_REVIEW", "CHANGES_REQUESTED", "REJECTED"] };
  const [roleProfile, content, publishedContentCount, seens, seriesDocs, planets, experiences, ownFeedPosts, ownCurrentWallPosts, shares, wallShares, feedSharePosts, followerCount, followingCount, seenByCount, supporterRows, viewerRelationships, viewerSeeSignal, profileMedia] = await Promise.all([
    Model.findOne({ user: owner._id }).lean(),
    Content.find(publishedFilter)
      .sort({ publishedAt: -1, _id: -1 }).limit(30).populate("creator", "name username avatar").lean(),
    Content.countDocuments(publishedFilter),
    Publication.find({ creator: owner._id, kind: "SEEN", status: seenStatus, ...(!profileOwner && { publishedSnapshot: { $exists: true } }), ...seenAudienceFilter }).select("+submittedSnapshot").sort({ isPinned: -1, publishedAt: -1, updatedAt: -1 }).populate("creator", "name username avatar").populate("series", "name").lean(),
    PublicationSeries.find({ creator: owner._id, archivedAt: null }).sort({ isPinned: -1, sortOrder: 1, updatedAt: -1, name: 1 }).lean(),
    Publication.find({ creator: owner._id, kind: { $in: ["WORLD", "PREMIUM_WORLD"] }, status: planetStatus, ...(!profileOwner && { publishedSnapshot: { $exists: true } }) }).select("+submittedSnapshot").sort({ "planet.slot": 1 }).limit(3).populate("creator", "name username avatar").lean(),
    Publication.find({ creator: owner._id, kind: "EXPERIENCE", status: planetStatus, ...(!profileOwner && { publishedSnapshot: { $exists: true } }) }).select("+submittedSnapshot").sort({ publishedAt: -1, updatedAt: -1 }).limit(3).populate("creator", "name username avatar").lean(),
    FeedPost.find({ author: owner._id, status: "published", ...wallProfileModerationFilter(owner._id, viewer), deletedAt: null }).sort({ publishedAt: -1, createdAt: -1 }).populate([{ path: "author", select: "name username avatar isVerified" }, { path: "reactions.user", select: "name username avatar isVerified" }, { path: "comments.user", select: "name username avatar isVerified" }]).lean(),
    WallPost.find({ creator: owner._id, status: "PUBLISHED" }).sort({ createdAt: -1 }).populate("creator", "name username avatar isVerified").lean(),
    SeenEngagement.find({ user: owner._id, type: "SHARE" }).sort({ createdAt: -1 }).limit(30).select("publication text createdAt").lean(),
    WallEngagement.find({ user: owner._id, type: "SHARE" }).sort({ createdAt: -1 }).limit(30).select("post text createdAt").lean(),
    FeedPost.find({ status: "published", visibility: "public", ...publicWallModerationFilter, deletedAt: null, "shares.user": owner._id }).sort({ "shares.createdAt": -1 }).limit(30).populate([{ path: "author", select: "name username avatar isVerified" }, { path: "reactions.user", select: "name username avatar isVerified" }, { path: "comments.user", select: "name username avatar isVerified" }, { path: "shares.user", select: "name username avatar isVerified role status" }]).lean(),
    ProfileRelationship.countDocuments({ target: owner._id, type: "FOLLOW" }),
    ProfileRelationship.countDocuments({ actor: owner._id, type: "FOLLOW" }),
    OrbitSignal.countDocuments({ targetUser: owner._id, type: "SEE_YOU", status: "active" }),
    owner.creatorApprovalStatus === "approved" || owner.role === "creator" ? DreamGift.distinct("supporter", { creator: owner._id }) : [],
    viewer?._id && String(viewer._id) !== String(owner._id) ? ProfileRelationship.find({ actor: viewer._id, target: owner._id }).select("type").lean() : [],
    viewer?._id && String(viewer._id) !== String(owner._id) ? OrbitSignal.findOne({ sender: viewer._id, targetUser: owner._id, type: "SEE_YOU", status: "active" }).select("_id").lean() : null,
    listProfileMediaForUser(owner._id, { limit: 12 }),
  ]);
  if (!roleProfile) throw new ApiError(404, "Profile not found");
  const seensBySeries = new Map();
  for (const seen of seens) {
    const seriesId = seen.series?._id || seen.series;
    if (!seriesId) continue;
    const key = String(seriesId);
    seensBySeries.set(key, [...(seensBySeries.get(key) || []), seen]);
  }
  const series = seriesDocs
    .map((item) => {
      const groupedSeens = seensBySeries.get(String(item._id)) || [];
      if (!profileOwner && !groupedSeens.length) return null;
      const previewSeens = groupedSeens.slice(0, 4).map((seen) => ({
        id: String(seen._id),
        title: seen.title || "Untitled Seen",
        coverMedia: seen.coverMedia || null,
        chapterCount: seen.publishedSnapshot?.chapters?.length || seen.submittedSnapshot?.chapters?.length || 0,
      }));
      return {
        id: String(item._id),
        name: item.name,
        title: item.name,
        description: item.description || "",
        coverMedia: item.coverMedia?.secureUrl ? item.coverMedia : previewSeens.find((seen) => seen.coverMedia)?.coverMedia || null,
        seenCount: groupedSeens.length,
        previewSeens,
        isPinned: Boolean(item.isPinned),
        sortOrder: item.sortOrder || 0,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      };
    })
    .filter(Boolean);
  const sharedSeens = shares.length ? await Publication.find({ _id: { $in: shares.map((item) => item.publication) }, kind: "SEEN", status: "PUBLISHED", ...seenAudienceFilter }).populate("creator", "name username avatar").populate("series", "name").lean() : [];
  const shareOrder = new Map(shares.map((item, index) => [String(item.publication), index]));
  const seenShareByPublication = new Map(shares.map((item) => [String(item.publication), item]));
  for (const seen of sharedSeens) {
    const share = seenShareByPublication.get(String(seen._id));
    seen.shareId = share?._id;
    seen.shareCaption = share?.text || "";
    seen.feedCreatedAt = share?.createdAt;
    seen.sharedBy = { id: owner._id, name: owner.name, username: owner.username, avatar: owner.avatar || "", verified: Boolean(owner.isVerified) };
  }
  sharedSeens.sort((left, right) => shareOrder.get(String(left._id)) - shareOrder.get(String(right._id)));
  const sharedWallPosts = wallShares.length ? await WallPost.find({ _id: { $in: wallShares.map((item) => item.post) }, status: "PUBLISHED" }).populate("creator", "name username avatar isVerified").lean() : [];
  const wallOrder = new Map(wallShares.map((item, index) => [String(item.post), index]));
  const wallCaptions = new Map(wallShares.map((item) => [String(item.post), item.text || ""]));
  const wallShareByPost = new Map(wallShares.map((item) => [String(item.post), item]));
  for (const post of sharedWallPosts) { const share = wallShareByPost.get(String(post._id)); post.shareCaption = wallCaptions.get(String(post._id)) || ""; post.shareId = share?._id; post.feedCreatedAt = share?.createdAt; }
  sharedWallPosts.sort((left, right) => wallOrder.get(String(left._id)) - wallOrder.get(String(right._id)));
  if (sharedWallPosts.length) {
    await Promise.all(sharedWallPosts.map(async (post) => { const original = await engagementForWallPost(post._id, viewer?._id); post.engagement = { ...(await engagementForWallShare(post.shareId, viewer?._id)), shareCount: original.shareCount, viewerShared: original.viewerShared }; }));
  }
  const sharedFeedPosts = feedSharePosts.flatMap((post) => (post.shares || [])
    .filter((share) => String(share.user?._id || share.user) === String(owner._id))
    .map((share) => serializePost(post, viewer, {
      feedId: `share-${share._id}`,
      shareId: String(share._id),
      feedCreatedAt: share.createdAt,
      shareCaption: share.caption || "",
      sharedBy: { id: owner._id, name: owner.name, username: owner.username, avatar: owner.avatar || "", verified: Boolean(owner.isVerified) },
    })));
  const pinnedMessageGroup = owner.pinnedMessageGroup ? await GroupConversation.findOne({ _id: owner.pinnedMessageGroup, members: owner._id, deletedAt: null }).select("name avatar members").lean() : null;
  const activePremiumMembership = viewer?._id && !profileOwner ? await PremiumMembership.findOne({
    user: viewer._id,
    creator: owner._id,
    status: { $in: ["ACTIVE", "CANCEL_AT_PERIOD_END"] },
    currentPeriodEnd: { $gt: new Date() },
  }).select("premiumPublication memberNumber currentPeriodEnd").lean() : null;
  const experienceEntitlements = viewer?._id && !profileOwner && experiences.length ? await WorldEntitlement.find({
    user: viewer._id,
    publication: { $in: experiences.map((item) => item._id) },
    status: "ACTIVE",
  }).select("publication").lean() : [];
  const entitledExperienceIds = new Set(experienceEntitlements.map((item) => String(item.publication)));
  const membershipIncludedExperienceIds = activePremiumMembership
    ? await activeIncludedExperienceIds(viewer._id, owner._id)
    : new Set();
  const experienceOwnerRows = experiences.length ? await WorldEntitlement.aggregate([
    { $match: { publication: { $in: experiences.map((item) => item._id) }, status: "ACTIVE" } },
    { $group: { _id: "$publication", ownerCount: { $sum: 1 } } },
  ]) : [];
  const experienceOwnerCounts = new Map(experienceOwnerRows.map((item) => [String(item._id), Number(item.ownerCount) || 0]));
  const paidSeenIds = seens.filter((item) => item.pricing?.mode === "ONE_TIME").map((item) => item._id);
  const [seenEntitlements, seenOwnerRows] = paidSeenIds.length ? await Promise.all([
    viewer?._id && !profileOwner ? WorldEntitlement.find({ user: viewer._id, publication: { $in: paidSeenIds }, status: "ACTIVE" }).select("publication").lean() : [],
    WorldEntitlement.aggregate([{ $match: { publication: { $in: paidSeenIds }, status: "ACTIVE" } }, { $group: { _id: "$publication", ownerCount: { $sum: 1 } } }]),
  ]) : [[], []];
  const entitledSeenIds = new Set(seenEntitlements.map((item) => String(item.publication)));
  const seenOwnerCounts = new Map(seenOwnerRows.map((item) => [String(item._id), Number(item.ownerCount) || 0]));
  const premiumWorldIds = planets.filter((item) => item.kind === "PREMIUM_WORLD").map((item) => item._id);
  const activeWorldMemberFilter = {
    premiumPublication: { $in: premiumWorldIds },
    status: { $in: ["ACTIVE", "CANCEL_AT_PERIOD_END"] },
    currentPeriodEnd: { $gt: new Date() },
  };
  const [worldMemberRows, worldMemberPreviewRows, worldOnlineRows] = premiumWorldIds.length ? await Promise.all([
    PremiumMembership.aggregate([
      { $match: activeWorldMemberFilter },
      { $group: { _id: "$premiumPublication", memberCount: { $sum: 1 }, monthlyStars: { $sum: "$starsPerPeriod" } } },
    ]),
    PremiumMembership.find(activeWorldMemberFilter).sort({ createdAt: 1 }).limit(12).populate("user", "name username avatar").lean(),
    PremiumMembership.aggregate([
      { $match: activeWorldMemberFilter },
      { $lookup: { from: "users", localField: "user", foreignField: "_id", as: "memberUser" } },
      { $unwind: "$memberUser" },
      { $match: { "memberUser.status": "active", "memberUser.lastSeenAt": { $gte: new Date(Date.now() - 5 * 60 * 1000) } } },
      { $group: { _id: "$premiumPublication", onlineMemberCount: { $sum: 1 } } },
    ]),
  ]) : [[], [], []];
  const worldMemberCounts = new Map(worldMemberRows.map((item) => [String(item._id), Number(item.memberCount) || 0]));
  const worldOnlineMemberCounts = new Map(worldOnlineRows.map((item) => [String(item._id), Number(item.onlineMemberCount) || 0]));
  const worldMonthlyIncomeUsd = new Map(worldMemberRows.map((item) => [String(item._id), (Number(item.monthlyStars) || 0) / 10]));
  const worldMemberPreviews = new Map();
  for (const membership of worldMemberPreviewRows) {
    if (!membership.user) continue;
    const key = String(membership.premiumPublication);
    const preview = worldMemberPreviews.get(key) || [];
    if (preview.length < 4) preview.push({ id: String(membership.user._id), name: membership.user.name, username: membership.user.username, avatar: membership.user.avatar || "" });
    worldMemberPreviews.set(key, preview);
  }
  const storyAudiences = await storyAudiencesFor(owner._id, viewer?._id);
  const activeStories = await Story.find({
    creator: owner._id,
    expiresAt: { $gt: new Date() },
    ...(profileOwner ? {} : {
      $or: [
        { audience: { $in: [...storyAudiences] } },
        ...(storyAudiences.has("everyone") ? [{ audience: { $exists: false } }] : []),
      ],
    }),
  }).sort({ createdAt: 1 }).populate("creator", "name username avatar isVerified role creatorApprovalStatus").lean();
  await resolveStorySources(activeStories, viewer?._id);
  const storyEngagements = viewer?._id && activeStories.length
    ? await StoryEngagement.find({ fan: viewer._id, story: { $in: activeStories.map((story) => story._id) } }).select("story viewedAt reaction").lean()
    : [];
  const storyEngagementById = new Map(storyEngagements.map((item) => [String(item.story), item]));
  const profileStories = activeStories.map((story) => {
    const engagement = storyEngagementById.get(String(story._id));
    const creator = story.creator || owner;
    return {
      id: String(story._id),
      creatorId: String(creator._id || owner._id),
      owner: {
        id: String(creator._id || owner._id),
        name: creator.name || owner.name,
        username: creator.username || owner.username,
        avatar: creator.avatar || owner.avatar || "",
        verified: Boolean(creator.isVerified ?? owner.isVerified),
        role: creator.creatorApprovalStatus === "approved" ? "creator" : creator.role || owner.role,
      },
      image: story.image?.url || "",
      mediaUrl: story.image?.url || "",
      thumbnailUrl: story.image?.url || "",
      mediaType: story.mediaType || "image",
      duration: story.duration || 5,
      editorMetadata: story.editorMetadata || {},
      audience: story.audience || "everyone",
      allowReactions: story.allowReactions !== false,
      allowReplies: story.allowReplies !== false,
      allowSharing: story.allowSharing !== false,
      caption: story.caption || "",
      createdAt: story.createdAt,
      expiresAt: story.expiresAt,
      viewed: Boolean(engagement?.viewedAt),
      viewerReaction: engagement?.reaction || null,
      isOwn: profileOwner,
      isOwner: profileOwner,
      sourceType: story.sourceType || "original",
      sourceSeenId: story.sourceSeen ? String(story.sourceSeen) : "",
    };
  });
  const activeStoryCount = profileStories.length;
  const profileSeenIds = [...new Set([...seens, ...sharedSeens].map((item) => String(item._id)))];
  if (profileSeenIds.length) {
    const objectIds = profileSeenIds.map((id) => new mongoose.Types.ObjectId(id));
    const [seenCountRows, seenReactionRows, seenPreviewRows, seenViewerRows] = await Promise.all([
      SeenEngagement.aggregate([{ $match: { publication: { $in: objectIds } } }, { $group: { _id: { publication: "$publication", type: "$type" }, count: { $sum: 1 } } }]),
      SeenEngagement.aggregate([{ $match: { publication: { $in: objectIds }, type: "REACTION" } }, { $group: { _id: { publication: "$publication", reaction: { $ifNull: ["$reaction", "LIKE"] } }, count: { $sum: 1 } } }]),
      SeenEngagement.find({ publication: { $in: objectIds }, type: "REACTION", actorAccountType: { $ne: "TEST" } }).sort({ updatedAt: -1, _id: -1 }).populate("user", "name username avatar isVerified").lean(),
      viewer?._id ? SeenEngagement.find({ publication: { $in: objectIds }, user: viewer._id, type: { $in: ["REACTION", "SHARE", "SAVE"] } }).lean() : [],
    ]);
    const counts = new Map();
    for (const row of seenCountRows) {
      const key = String(row._id.publication);
      counts.set(key, { ...(counts.get(key) || {}), [row._id.type]: row.count });
    }
    const reactionSummaries = new Map();
    for (const row of seenReactionRows.sort((first, second) => second.count - first.count)) {
      const key = String(row._id.publication);
      const current = reactionSummaries.get(key) || { reactionBreakdown: {}, topReactions: [] };
      current.reactionBreakdown[row._id.reaction] = row.count;
      current.topReactions.push(row._id.reaction);
      reactionSummaries.set(key, current);
    }
    const previews = new Map();
    seenPreviewRows.sort((first, second) => Number(String(second.user?._id || "") === String(viewer?._id || "")) - Number(String(first.user?._id || "") === String(viewer?._id || ""))).forEach((row) => {
      if (!row.user?._id) return;
      const key = String(row.publication);
      const current = previews.get(key) || [];
      if (current.length < 2) current.push({ id: String(row.user._id), name: row.user.name || row.user.username || "User", username: row.user.username || "", avatar: row.user.avatar || "", verified: Boolean(row.user.isVerified) });
      previews.set(key, current);
    });
    const viewerStates = new Map();
    seenViewerRows.forEach((row) => {
      const key = String(row.publication);
      const current = viewerStates.get(key) || {};
      if (row.type === "REACTION") current.viewerReaction = row.reaction || "LIKE";
      if (row.type === "SHARE") current.viewerShared = true;
      if (row.type === "SAVE") current.viewerSaved = true;
      viewerStates.set(key, current);
    });
    [...seens, ...sharedSeens].forEach((item) => {
      const key = String(item._id);
      const count = counts.get(key) || {};
      const reactions = reactionSummaries.get(key) || { reactionBreakdown: {}, topReactions: [] };
      const viewerState = viewerStates.get(key) || {};
      item.engagement = { reactionCount: count.REACTION || 0, reactionBreakdown: reactions.reactionBreakdown, topReactions: reactions.topReactions.slice(0, 3), reactorPreviews: previews.get(key) || [], commentCount: count.COMMENT || 0, shareCount: count.SHARE || 0, saveCount: count.SAVE || 0, viewCount: (count.WALKED || 0) + (count.REACTION || 0) + (count.COMMENT || 0) + (count.SHARE || 0) + (count.SAVE || 0), viewerReaction: viewerState.viewerReaction || null, viewerShared: Boolean(viewerState.viewerShared), viewerSaved: Boolean(viewerState.viewerSaved) };
    });
  }
  if (ownCurrentWallPosts.length) await attachEntityMetadata(ownCurrentWallPosts, viewer || null);
  const currentWallPosts = await Promise.all(ownCurrentWallPosts.map(async (post) => serializeWallPost(post, await engagementForWallPost(post._id, viewer?._id))));
  const ownWallPosts = [...ownFeedPosts.map((post) => serializePost(post, viewer)), ...currentWallPosts]
    .sort((left, right) => new Date(right.feedCreatedAt || right.publishedAt || right.createdAt) - new Date(left.feedCreatedAt || left.publishedAt || left.createdAt));
  const legacyRepostOps = [
    ...sharedSeens.filter((item) => String(item.creator?._id || item.creator) !== String(owner._id)).map((item) => ({ updateOne: { filter: { user: owner._id, kind: "seen", targetId: item._id }, update: { $set: { targetModel: "Publication", originalAuthor: item.creator?._id || item.creator }, $setOnInsert: { createdAt: item.feedCreatedAt || item.createdAt } }, upsert: true } })),
    ...sharedWallPosts.filter((item) => String(item.creator?._id || item.creator) !== String(owner._id)).map((item) => ({ updateOne: { filter: { user: owner._id, kind: "note", targetId: item._id }, update: { $set: { targetModel: "WallPost", originalAuthor: item.creator?._id || item.creator }, $setOnInsert: { createdAt: item.feedCreatedAt || item.createdAt } }, upsert: true } })),
    ...feedSharePosts.filter((item) => String(item.author?._id || item.author) !== String(owner._id)).map((item) => { const share = (item.shares || []).find((entry) => String(entry.user?._id || entry.user) === String(owner._id)); return { updateOne: { filter: { user: owner._id, kind: "note", targetId: item._id }, update: { $set: { targetModel: "FeedPost", originalAuthor: item.author?._id || item.author }, $setOnInsert: { createdAt: share?.createdAt || item.createdAt } }, upsert: true } }; }),
  ];
  if (legacyRepostOps.length) await Repost.bulkWrite(legacyRepostOps, { ordered: false });
  const repostRows = await Repost.find({ user: owner._id }).sort({ createdAt: -1 }).limit(100).populate("originalAuthor", "name username avatar isVerified").lean();
  const idsFor = (kind) => repostRows.filter((row) => row.kind === kind).map((row) => row.targetId);
  const feedNoteIds = repostRows.filter((row) => row.kind === "note" && row.targetModel === "FeedPost").map((row) => row.targetId);
  const wallNoteIds = repostRows.filter((row) => row.kind === "note" && row.targetModel !== "FeedPost").map((row) => row.targetId);
  const feedCommentIds = repostRows.filter((row) => row.kind === "cm" && row.targetModel === "FeedPost").map((row) => row.targetId);
  const [repostSeens, repostNotes, repostFeedNotes, repostPhotos, seenComments, wallComments, shareComments, feedCommentPosts] = await Promise.all([
    Publication.find({ _id: { $in: idsFor("seen") }, kind: "SEEN", status: "PUBLISHED", ...seenAudienceFilter }).select("title coverMedia creator").lean(),
    WallPost.find({ _id: { $in: wallNoteIds }, status: "PUBLISHED" }).select("text media creator").lean(),
    FeedPost.find({ _id: { $in: feedNoteIds }, status: "published", visibility: "public", ...publicWallModerationFilter, deletedAt: null }).select("text images author").lean(),
    ProfileMedia.find({ _id: { $in: idsFor("photo") }, type: "image" }).select("url thumbnailUrl caption user").lean(),
    SeenEngagement.find({ _id: { $in: repostRows.filter((row) => row.kind === "cm" && row.targetModel === "SeenEngagement").map((row) => row.targetId) }, type: "COMMENT" }).select("text publication user").lean(),
    WallEngagement.find({ _id: { $in: repostRows.filter((row) => row.kind === "cm" && row.targetModel === "WallEngagement").map((row) => row.targetId) }, type: "COMMENT" }).select("text post user").lean(),
    WallShareEngagement.find({ _id: { $in: repostRows.filter((row) => row.kind === "cm" && row.targetModel === "WallShareEngagement").map((row) => row.targetId) }, type: "COMMENT" }).select("text share user").lean(),
    FeedPost.find({ "comments._id": { $in: feedCommentIds }, status: "published", visibility: "public", ...publicWallModerationFilter, deletedAt: null }).select("comments").lean(),
  ]);
  const sources = new Map([...repostSeens, ...repostNotes, ...repostFeedNotes, ...repostPhotos, ...seenComments, ...wallComments, ...shareComments].map((item) => [String(item._id), item]));
  feedCommentPosts.forEach((post) => (post.comments || []).forEach((comment) => { if (feedCommentIds.some((id) => String(id) === String(comment._id))) sources.set(String(comment._id), { ...comment, post: post._id }); }));
  const reposts = repostRows.flatMap((row) => {
    const source = sources.get(String(row.targetId)); if (!source) return [];
    const author = row.originalAuthor || {};
    const base = { id: String(row._id), kind: row.kind, targetId: String(row.targetId), repostedAt: row.createdAt, author: { id: String(author._id || ""), name: author.name || author.username || "Author", username: author.username || "", avatar: author.avatar || "", verified: Boolean(author.isVerified) } };
    if (row.kind === "seen") return [{ ...base, title: source.title || "Untitled Seen", imageUrl: source.coverMedia?.secureUrl || source.coverMedia?.url || "", route: `/seen/${source._id}` }];
    if (row.kind === "note") return [{ ...base, title: source.text || "Wall note", imageUrl: source.media?.[0]?.url || source.images?.[0]?.url || "", route: `/posts/${source._id}` }];
    if (row.kind === "photo") return [{ ...base, title: source.caption || "Photo", imageUrl: source.thumbnailUrl || source.url, route: author.username ? `/profile/${author.username}?media=${source._id}` : "" }];
    const route = source.publication ? `/seen/${source.publication}` : source.post ? `/posts/${source.post}` : "";
    return [{ ...base, title: source.text || "Reply", imageUrl: author.avatar || "", route }];
  });
  const typicalReplyHours = roleProfile.directAccessEnabled || roleProfile.directCallEnabled ? await creatorTypicalReplyHours(owner._id) : null;
  return serializeUnifiedProfile({ blockedCallCountries: (await getMonetizationPolicy()).blockedCallCountries, owner, roleProfile, content, media: profileMedia, pinnedMessageGroup, planets, experiences, entitledExperienceIds, experienceOwnerCounts, entitledSeenIds, seenOwnerCounts, membershipIncludedExperienceIds, premiumMembershipPublicationId: activePremiumMembership?.premiumPublication || null, viewerWorldMembership: activePremiumMembership, publishedContentCount, reposts, seens, series, sharedSeens, sharedWallPosts: [...sharedFeedPosts, ...sharedWallPosts], ownWallPosts, supporterCount: supporterRows.length, viewer, followerCount, followingCount, seenByCount, viewerRelationships, viewerSeeSignalSent: Boolean(viewerSeeSignal), activeStoryCount, profileStories, worldMemberCounts, worldMemberPreviews, worldOnlineMemberCounts, worldMonthlyIncomeUsd, typicalReplyHours });
}

async function relationshipTarget(username) {
  const target = await User.findOne({ username: normalizeUsername(username), role: { $in: ["fan", "creator"] }, status: "active" }).select("_id username");
  if (!target) throw new ApiError(404, "Profile not found");
  return target;
}

export const getProfileExperiences = asyncHandler(async (req, res) => {
  const owner = await User.findOne({ username: normalizeUsername(req.params.username), status: "active" }).select("_id name username avatar isVerified").lean();
  if (!owner) throw new ApiError(404, "Profile not found");
  const experiences = await Publication.find({ creator: owner._id, kind: "EXPERIENCE", status: { $in: ["PUBLISHED", "PENDING_REVIEW", "CHANGES_REQUESTED"] }, publishedSnapshot: { $exists: true } }).sort({ publishedAt: -1, updatedAt: -1 }).populate("creator", "name username avatar isVerified").lean();
  const ids = experiences.map((item) => item._id);
  const [entitlements, ownerRows, membership] = await Promise.all([
    req.user?._id && ids.length ? WorldEntitlement.find({ user: req.user._id, publication: { $in: ids }, status: "ACTIVE" }).select("publication").lean() : [],
    ids.length ? WorldEntitlement.aggregate([{ $match: { publication: { $in: ids }, status: "ACTIVE" } }, { $group: { _id: "$publication", count: { $sum: 1 } } }]) : [],
    req.user?._id ? PremiumMembership.findOne({ user: req.user._id, creator: owner._id, status: { $in: ["ACTIVE", "CANCEL_AT_PERIOD_END"] }, currentPeriodEnd: { $gt: new Date() } }).select("premiumPublication").lean() : null,
  ]);
  const entitled = new Set(entitlements.map((item) => String(item.publication)));
  const membershipIncludedExperienceIds = membership
    ? await activeIncludedExperienceIds(req.user._id, owner._id)
    : new Set();
  const counts = new Map(ownerRows.map((item) => [String(item._id), Number(item.count) || 0]));
  const items = experiences.map((item) => {
    const serialized = serializePublication(item, req.user || null, { entitlement: entitled.has(String(item._id)) ? "ENTITLED_EXPERIENCE" : membershipIncludedExperienceIds.has(String(item._id)) ? "ACTIVE_PREMIUM_MEMBER" : null });
    return serialized ? { ...serialized, ownerCount: counts.get(String(item._id)) || 0 } : null;
  }).filter(Boolean);
  return sendResponse(res, 200, "Profile Experiences fetched", { creator: { name: owner.name, username: owner.username, avatar: owner.avatar || "", verified: Boolean(owner.isVerified) }, items });
});

export const toggleProfileFollow = asyncHandler(async (req, res) => {
  const relationship = await toggleFollowRelationship({ actor: req.user, targetUsername: req.params.username });
  req.app.get("io")?.to(`user:${relationship.targetUserId}`).emit("activity:updated");
  const sessionId = readAnalyticsSessionId(req);
  if (relationship.active && sessionId) {
    await recordAnalyticsEvent({
      entityId: relationship.targetUserId,
      entityType: "profile",
      eventType: "FOLLOW",
      metadata: { targetUserId: relationship.targetUserId },
      req,
      sessionId,
      source: req.body.source || "profile",
      userId: req.user._id,
    });
  }
  return sendResponse(res, 200, "Follow relationship updated", { relationship });
});
export const toggleProfileSeeSignal = asyncHandler(async (req, res) => {
  if (!["fan", "creator"].includes(req.user.role)) throw new ApiError(403, "This action is available to fan and creator accounts");
  const target = await relationshipTarget(req.params.username);
  const signal = await sendSeeYouSignal({ sender: req.user, targetUserId: target._id });
  req.app.get("io")?.to(`user:${signal.targetUserId}`).emit("activity:updated");
  return sendResponse(res, 200, "See signal updated", {
    relationship: {
      active: true,
      targetUserId: signal.targetUserId,
      username: target.username,
      signalId: signal.signalId,
    },
  });
});

export const reportUnifiedProfile = asyncHandler(async (req, res) => {
  const username = normalizeUsername(req.params.username);
  const reportedUser = await User.findOne({ username }).select("name username avatar role");
  if (!reportedUser) throw new ApiError(404, "Profile not found");
  if (String(reportedUser._id) === String(req.user._id)) throw new ApiError(400, "You cannot report your own profile");
  const reason = normalizeReportReason(req.body.reason, "");
  if (!reason) throw new ApiError(400, "Select a valid report reason");
  const details = String(req.body.details || "").trim().slice(0, 1000);
  try {
    const report = await MessageReport.create({
      reporter: req.user._id,
      reportedUser: reportedUser._id,
      scope: "PROFILE",
      reason,
      details,
      snapshot: { frozenAt: new Date(), userId: String(reportedUser._id), username: reportedUser.username, name: reportedUser.name, avatar: reportedUser.avatar, role: reportedUser.role },
    });
    return sendResponse(res, 201, "Profile report received", { reportId: String(report._id), status: report.status });
  } catch (error) {
    if (error?.code === 11000) throw new ApiError(409, "You already reported this profile");
    throw error;
  }
});

export const getOwnUnifiedProfile = asyncHandler(async (req, res) => {
  if (!["fan", "creator"].includes(req.user.role)) throw new ApiError(404, "Profile not found");
  return sendResponse(res, 200, "Profile fetched", await loadProfile(req.user, req.user));
});

export const updateOwnProfileStatus = asyncHandler(async (req, res) => {
  if (!["fan", "creator"].includes(req.user.role)) throw new ApiError(403, "Profile status is available to fan and creator accounts");
  const { activeStatus, cleared } = buildProfileStatusFromPayload(req.body);
  await User.updateOne(
    { _id: req.user._id },
    { $set: { activeStatus, ...manualPresenceReset() }, $inc: { "presenceState.revision": 1 } },
    { runValidators: true },
  );
  req.user.activeStatus = activeStatus;
  req.app.get("io")?.emit("status:updated", { userId: String(req.user._id), activeStatus: serializeProfileStatus(activeStatus) });
  return sendResponse(res, 200, cleared ? "Status cleared" : "Status updated", {
    activeStatus: serializeProfileStatus(req.user.activeStatus),
  });
});

export const getOwnProfileViewers = asyncHandler(async (req, res) => {
  if (!["fan", "creator"].includes(req.user.role)) throw new ApiError(403, "Profile activity is available to fan and creator accounts");
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const endOfToday = new Date(startOfToday);
  endOfToday.setDate(endOfToday.getDate() + 1);
  const now = new Date();
  const [recentSignals, todaySignals] = await Promise.all([
    OrbitSignal.aggregate([
      { $match: { targetUser: req.user._id, type: "SEE_YOU", status: "active" } },
      { $addFields: { signalOccurredAt: { $ifNull: ["$signaledAt", "$createdAt"] } } },
      { $sort: { signalOccurredAt: -1, _id: -1 } },
      { $limit: limit },
      { $lookup: { from: User.collection.name, localField: "sender", foreignField: "_id", as: "sender" } },
      { $unwind: "$sender" },
      { $match: { "sender.status": "active", "sender.role": { $in: ["fan", "creator"] } } },
      { $project: { _id: 1, signalOccurredAt: 1, sender: { _id: 1, name: 1, username: 1, avatar: 1, isVerified: 1, role: 1 } } },
    ]),
    OrbitSignal.aggregate([
      { $match: { targetUser: req.user._id, type: "SEE_YOU", status: "active" } },
      { $addFields: { signalOccurredAt: { $ifNull: ["$signaledAt", "$createdAt"] } } },
      { $match: { signalOccurredAt: { $gte: startOfToday, $lt: endOfToday, $lte: now } } },
      { $group: { _id: "$sender" } },
      { $lookup: { from: User.collection.name, localField: "_id", foreignField: "_id", as: "sender" } },
      { $unwind: "$sender" },
      { $match: { "sender.status": "active", "sender.role": { $in: ["fan", "creator"] } } },
      { $count: "count" },
    ]),
  ]);
  const signals = recentSignals.flatMap((signal) => {
    if (!signal.sender) return [];
    return [{
      id: signal._id,
      type: "SEE_YOU",
      description: "said \"I see you\"",
      createdAt: signal.signalOccurredAt,
      actor: {
        id: signal.sender._id,
        displayName: signal.sender.name,
        username: signal.sender.username,
        avatarUrl: signal.sender.avatar || "",
        verified: Boolean(signal.sender.isVerified),
        role: signal.sender.role,
      },
    }];
  });
  return sendResponse(res, 200, "Profile activity fetched", {
    seenTodayCount: Number(todaySignals[0]?.count || 0),
    signals,
    worldVisitorCount: 0,
  });
});

export const getOwnProfileConnections = asyncHandler(async (req, res) => {
  const type = req.query.type;
  if (!["followers", "following", "supporters", "seen-by"].includes(type)) throw new ApiError(400, "Connection type must be followers, following, supporters, or seen-by");

  return sendConnections({ owner: req.user, type, req, res });
});

async function decorateConnectionAccounts(accounts, viewer) {
  const ids = accounts.map((account) => account.id).filter(Boolean);
  if (!ids.length) return accounts;
  const [relationships, creatorProfiles, fanProfiles, followers] = await Promise.all([
    viewer?._id ? ProfileRelationship.find({ actor: viewer._id, target: { $in: ids }, type: "FOLLOW" }).select("target").lean() : [],
    CreatorProfile.find({ user: { $in: ids } }).select("user bio orbitStatus category").lean(),
    FanProfile.find({ user: { $in: ids } }).select("user bio orbitStatus").lean(),
    viewer?._id ? ProfileRelationship.find({ target: viewer._id, actor: { $in: ids }, type: "FOLLOW" }).select("actor").lean() : [],
  ]);
  const followedBy = new Set(followers.map(item => String(item.actor)));
  const following = new Set(relationships.map((item) => String(item.target)));
  const details = new Map([...creatorProfiles, ...fanProfiles].map((item) => [String(item.user), item]));
  return accounts.map((account) => {
    const detail = details.get(String(account.id));
    return {
      ...account,
      bio: detail?.orbitStatus || detail?.category || detail?.bio || "",
      following: following.has(String(account.id)),
      mutual: following.has(String(account.id)) && followedBy.has(String(account.id)),
      isSelf: Boolean(viewer?._id && String(viewer._id) === String(account.id)),
    };
  });
}

async function sendConnections({ owner, type, req, res }) {
  if (type === "supporters" && owner.creatorApprovalStatus !== "approved") {
    return sendResponse(res, 200, "Profile connections fetched", { accounts: [], pagination: { page: 1, limit: 30, total: 0, hasMore: false } });
  }

  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
  if (type === "seen-by") {
    const filter = { targetUser: owner._id, type: "SEE_YOU", status: "active" };
    const [signals, total] = await Promise.all([
      OrbitSignal.find(filter).sort({ signaledAt: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate({ path: "sender", match: { status: "active" }, select: "name username avatar isVerified role" }).lean(),
      OrbitSignal.countDocuments(filter),
    ]);
    const accounts = signals.flatMap((signal) => signal.sender ? [{ signalOccurredAt: signal.signaledAt || signal.createdAt, id: signal.sender._id, name: signal.sender.name, username: signal.sender.username, avatar: signal.sender.avatar || "", verified: Boolean(signal.sender.isVerified), role: signal.sender.role }] : []);
    return sendResponse(res, 200, "Profile connections fetched", { accounts: await decorateConnectionAccounts(accounts, req.user), pagination: { page, limit, total, hasMore: page * limit < total } });
  }
  if (type === "supporters") {
    const supporterIds = await DreamGift.distinct("supporter", { creator: owner._id, privateSupport: false });
    const total = supporterIds.length;
    const pageIds = supporterIds.slice((page - 1) * limit, page * limit);
    const users = await User.find({ _id: { $in: pageIds }, status: "active" }).select("name username avatar isVerified role").lean();
    const byId = new Map(users.map((account) => [String(account._id), account]));
    const accounts = pageIds.flatMap((id) => {
      const account = byId.get(String(id));
      return account ? [{ id: account._id, name: account.name, username: account.username, avatar: account.avatar || "", verified: Boolean(account.isVerified), role: account.role }] : [];
    });
    return sendResponse(res, 200, "Profile connections fetched", { accounts: await decorateConnectionAccounts(accounts, req.user), pagination: { page, limit, total, hasMore: page * limit < total } });
  }

  const userPath = type === "followers" ? "actor" : "target";
  const filter = type === "followers"
    ? { target: owner._id, type: "FOLLOW" }
    : { actor: owner._id, type: "FOLLOW" };
  const [relationships, total] = await Promise.all([
    ProfileRelationship.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate({ path: userPath, match: { status: "active" }, select: "name username avatar isVerified role" })
      .lean(),
    ProfileRelationship.countDocuments(filter),
  ]);
  const accounts = relationships.flatMap((relationship) => {
    const account = relationship[userPath];
    return account ? [{ id: account._id, name: account.name, username: account.username, avatar: account.avatar || "", verified: Boolean(account.isVerified), role: account.role }] : [];
  });
  return sendResponse(res, 200, "Profile connections fetched", { accounts: await decorateConnectionAccounts(accounts, req.user), pagination: { page, limit, total, hasMore: page * limit < total } });
}

export const getProfileConnections = asyncHandler(async (req, res) => {
  const type = req.query.type;
  if (!["followers", "following", "supporters", "seen-by"].includes(type)) throw new ApiError(400, "Connection type must be followers, following, supporters, or seen-by");
  const owner = await User.findOne({ username: normalizeUsername(req.params.username), role: { $in: ["fan", "creator"] }, status: "active" });
  if (!owner) throw new ApiError(404, "Profile not found");
  return sendConnections({ owner, type, req, res });
});

export const getUnifiedProfileByUsername = asyncHandler(async (req, res) => {
  const username = normalizeUsername(req.params.username);
  let owner = await User.findOne({ username, role: { $in: ["fan", "creator"] }, status: "active", profileModerationHiddenAt: null });
  if (!owner) {
    const reservation = await UsernameReservation.findOne({ username, expiresAt: { $gt: new Date() } }).select("user").lean();
    if (reservation) owner = await User.findOne({ _id: reservation.user, role: { $in: ["fan", "creator"] }, status: "active", profileModerationHiddenAt: null });
  }
  if (!owner) throw new ApiError(404, "Profile not found");
  const Model = profileModelFor(owner);
  const visibility = await Model.findOne({ user: owner._id }).select("profileVisibility").lean();
  if (!visibility) throw new ApiError(404, "Profile not found");
  const data = await loadProfile(owner, req.user || null);
  const sessionId = readAnalyticsSessionId(req);
  if (req.user?._id && String(req.user._id) !== String(owner._id) && sessionId) {
    await recordAnalyticsEvent({
      entityId: String(owner._id),
      entityType: "profile",
      eventType: "PROFILE_VIEW",
      metadata: { profileUserId: String(owner._id) },
      req,
      sessionId,
      source: req.query.source || "profile",
      userId: req.user._id,
    });
  }
  return sendResponse(res, 200, "Profile fetched", data);
});

export const getProfileSaved = asyncHandler(async (req, res) => {
  const owner = await User.findOne({ username: normalizeUsername(req.params.username), role: { $in: ["fan", "creator"] }, status: "active", profileModerationHiddenAt: null });
  if (!owner) throw new ApiError(404, "Profile not found");
  const roleProfile = await profileModelFor(owner).findOne({ user: owner._id }).select("privacySettings.savedPlacesVisibility").lean();
  if (!roleProfile) throw new ApiError(404, "Profile not found");
  const viewerId = req.user?._id;
  const [following, blocked] = viewerId && String(viewerId) !== String(owner._id) ? await Promise.all([
    ProfileRelationship.exists({ actor: viewerId, target: owner._id, type: "FOLLOW" }),
    UserBlock.exists({ $or: [{ blocker: viewerId, blocked: owner._id }, { blocker: owner._id, blocked: viewerId }] }),
  ]) : [false, false];
  if (!canViewProfileSaved({ ownerId: owner._id, viewerId, visibility: roleProfile.privacySettings?.savedPlacesVisibility || "everyone", following, blocked })) throw new ApiError(403, "This profile's saved content is private", "PROFILE_SAVED_PRIVATE");
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
  const result = await listSavedPostsPage(req.user || null, { page, limit, offset: (page - 1) * limit }, { savedBy: owner._id, publicProfile: true });
  return sendResponse(res, 200, "Profile saved content fetched", result);
});

export const getOrbitCreators = asyncHandler(async (req, res) => {
  const profiles = await CreatorProfile.find({ profileVisibility: "public" }).select("user city country bio coverPhoto").populate({ path: "user", match: { status: "active", role: { $in: ["fan", "creator"] }, creatorApprovalStatus: "approved" }, select: "name username avatar isVerified" }).sort({ updatedAt: -1 }).limit(24).lean();
  const visible = profiles.filter((profile) => profile.user && String(profile.user._id) !== String(req.user._id));
  const creatorIds = visible.map((profile) => profile.user._id);
  const publications = await Publication.find({ creator: { $in: creatorIds }, kind: { $in: ["WORLD", "PREMIUM_WORLD"] }, status: "PUBLISHED" }).select("creator kind title planet publishedAt").sort({ publishedAt: -1 }).lean();
  const planetsByCreator = new Map();
  for (const publication of publications) planetsByCreator.set(String(publication.creator), [...(planetsByCreator.get(String(publication.creator)) || []), { id: publication._id, kind: publication.kind, emoji: publication.planet?.emoji || (publication.kind === "PREMIUM_WORLD" ? "💠" : "🪐"), slot: publication.planet?.slot }]);
  const creators = visible.map((item) => ({ id: item.user._id, name: item.user.name, username: item.user.username, avatar: item.user.avatar || "", verified: Boolean(item.user.isVerified), location: [item.city, item.country].filter(Boolean).join(", "), bio: item.bio || "", cover: item.coverPhoto || "", planets: (planetsByCreator.get(String(item.user._id)) || []).slice(0, 3) }));
  return sendResponse(res, 200, "Orbit creators fetched", { creators });
});
