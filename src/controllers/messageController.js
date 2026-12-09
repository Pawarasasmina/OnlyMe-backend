import { messageEvidenceRow } from "../services/messageEvidenceService.js";
import { isAtSeen } from "../services/presenceService.js";
import { emitPrivateMessage } from "../services/responsePrivacyService.js";
import { serializeProfileStatus } from "../services/statusService.js";
import { findConversationState, giftConversationState } from "../services/giftConversationService.js";
import { publicWallModerationFilter } from "../services/wallModerationAccess.js";
import Dream from "../models/Dream.js";
import { referralCodes } from "../services/referralService.js";
import mongoose from "mongoose";
import CreatorProfile from "../models/CreatorProfile.js";
import FanProfile from "../models/FanProfile.js";
import Conversation from "../models/Conversation.js";
import Message from "../models/Message.js";
import DAWindow from "../models/DAWindow.js";
import FeedPost from "../models/FeedPost.js";
import MessageReport from "../models/MessageReport.js";
import ProfileRelationship from "../models/ProfileRelationship.js";
import Publication from "../models/Publication.js";
import Story from "../models/Story.js";
import User from "../models/User.js";
import UserBlock from "../models/UserBlock.js";
import GroupConversation from "../models/GroupConversation.js";
import GroupMessage from "../models/GroupMessage.js";
import Gift from "../models/Gift.js";
import ChatGift from "../models/ChatGift.js";
import Notification from "../models/Notification.js";
import CallSession from "../models/CallSession.js";
import PremiumMembership from "../models/PremiumMembership.js";
import WorldEntitlement from "../models/WorldEntitlement.js";
import DreamGift from "../models/DreamGift.js";
import ApiError from "../utils/ApiError.js";
import { isGlobalReaction } from "../constants/reactionSet.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendMessageBadgeResponse as sendResponse } from "../services/worldMemberBadgeService.js";
import { messageVoiceUrl, uploadMessageVoice } from "../services/messageVoiceStorageService.js";
import { messageVideoUrl, uploadMessageVideo } from "../services/messageVideoStorageService.js";
import { messageImageUrl, uploadMessageImage } from "../services/messageImageStorageService.js";
import { assertMessagingAccess } from "../services/messagingAccessService.js";
import { createDirectAccessMessageAtomic, creatorTypicalReplyHours, releaseDirectAccessMessageReservation, reserveDirectAccessMessage, serializeDAWindow, settleDirectAccessReply } from "../services/directAccessService.js";
import { canAccessPublicationAudience, serializePublication } from "../services/publicationAccessService.js";
import { executeFinancialCommand } from "../services/financialCommandService.js";
import { callAvailabilityForUser } from "../services/callAvailabilityService.js";
import { safeWallet, transferStars } from "../services/walletLedgerService.js";
import { fingerprint, idempotencyKey } from "../validators/financialValidator.js";
import { giftAllowedForRecipient, giftsForRecipient, giftAnimation, serializeGift } from "../services/giftPreferenceService.js";
import { recordPrivateShare } from "../services/contentShareService.js";
import { requireCountryFeature } from "../services/monetizationService.js";

const userFields = "name username avatar role creatorApprovalStatus isVerified status read_receipts activity_status activeStatus";
const isApprovedCreator = (user) => user?.creatorApprovalStatus === "approved";
const person = (user, reason = "") => user && ({ id: user._id.toString(), displayName: user.name, name: user.name, username: user.username, avatarUrl: user.avatar || null, role: user.creatorApprovalStatus === "approved" ? "creator" : "fan", isCreator: user.creatorApprovalStatus === "approved", isVerified: Boolean(user.isVerified), activeStatus: serializeProfileStatus(user.activeStatus), atSeenActive: Boolean(user.activeStatus?.isActive && isAtSeen(user.activeStatus)), reason });
const DISAPPEARING_SECONDS = new Set([0, 3, 10, 30]);
const disappearingSeconds = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const seconds = Number(value);
  if (!DISAPPEARING_SECONDS.has(seconds)) throw new ApiError(400, "Invalid disappearing message timer");
  return seconds;
};
const serializedReply = (reply) => reply ? {
  id: String(reply._id || reply),
  senderId: reply.sender ? String(reply.sender?._id || reply.sender) : null,
  body: reply.deletedAt ? "Message unavailable" : reply.body || "Original message",
} : null;
const serializedSharedContent = (sharedContent, deletedAt = null) => {
  if (deletedAt || !sharedContent?.contentType) return null;
  return {
    contentType: sharedContent.contentType,
    contentId: sharedContent.contentId ? String(sharedContent.contentId) : null,
    route: sharedContent.route || "",
    title: sharedContent.title || "",
    previewText: sharedContent.previewText || "",
    imageUrl: sharedContent.imageUrl || "",
    ticket: sharedContent.contentType === "ticket" ? sharedContent.ticket : undefined,
    author: sharedContent.author?.id ? {
      id: String(sharedContent.author.id),
      name: sharedContent.author.name || "",
      username: sharedContent.author.username || "",
      avatarUrl: sharedContent.author.avatarUrl || "",
    } : null,
  };
};
const serializedMessage = (message) => ({ id: message._id.toString(), clientMessageId: message.clientMessageId || null, senderId: (message.sender?._id || message.sender).toString(), recipientId: (message.recipient?._id || message.recipient).toString(), body: message.deletedAt ? "This message was deleted" : message.body, mediaType: message.mediaType || "text", messageKind: message.messageKind || "USER_MESSAGE", messageChannel: message.messageChannel || "STANDARD", directAccessWindowId: message.directAccessWindow ? String(message.directAccessWindow) : null, forwarded: Boolean(message.forwardedFrom), deletedAt: message.deletedAt || null, gift: !message.deletedAt && message.mediaType === "gift" && message.gift?.giftId ? { id: String(message.gift.giftId), name: message.gift.name, caption: message.gift.caption || "", stars: message.gift.stars, imageUrl: message.gift.imageUrl, displayScale: message.gift.displayScale || 100, imagePositionX: message.gift.imagePositionX || 0, imagePositionY: message.gift.imagePositionY || 0, idleMotion: message.gift.idleMotion || "hover", motionDelay: message.gift.motionDelay || 0, showShine: Boolean(message.gift.showShine), showHalo: Boolean(message.gift.showHalo), celebrationTier: message.gift.celebrationTier || "AUTO", effectFamily: message.gift.effectFamily || "glass", objectEffect: message.gift.objectEffect || "none", animationConfigured: Boolean(message.gift.animationConfigured) } : null, image: !message.deletedAt && message.mediaType === "image" && message.image?.assetId ? { url: messageImageUrl(message.image), width: message.image.width, height: message.image.height } : null, audio: !message.deletedAt && message.mediaType === "audio" && message.audio?.assetId ? { url: messageVoiceUrl(message.audio), duration: message.audio.duration, waveform: message.audio.waveform || [] } : null, video: !message.deletedAt && message.mediaType === "video" && message.video?.assetId ? { url: messageVideoUrl(message.video), duration: message.video.duration, width: message.video.width, height: message.video.height } : null, readAt: message.readAt || null, delivered: Boolean(message.deliveredAt || message.readAt), createdAt: message.createdAt, replyTo: serializedReply(message.replyTo), reactions: message.deletedAt ? [] : (message.reactions || []).map((reaction) => ({ userId: String(reaction.user?._id || reaction.user), emoji: reaction.emoji })), storyReply: !message.deletedAt && (message.storyReply?.story || message.storyReply?.worldPublication) ? { storyId: message.storyReply.story ? String(message.storyReply.story) : null, worldId: message.storyReply.worldPublication ? String(message.storyReply.worldPublication) : undefined, worldBlockId: message.storyReply.worldBlockId || undefined, imageUrl: message.storyReply.imageUrl, caption: message.storyReply.caption, questionPrompt: message.storyReply.questionPrompt || "", expiresAt: message.storyReply.expiresAt || null } : null, sharedContent: serializedSharedContent(message.sharedContent, message.deletedAt), disappearAfterSeconds: message.disappearAfterSeconds ?? null, openedAt: message.openedAt || null, expiresAt: message.expiresAt || null });
const protectedMessage = (payload) => payload.disappearAfterSeconds === null ? payload : { ...payload, body: "Disappearing message", image: null, audio: null, video: null, gift: null, sharedContent: null, storyReply: null, locked: true };
const validId = (value) => {
  if (!mongoose.isValidObjectId(value)) throw new ApiError(400, "Invalid account id");
};
const emitDirectAccessUpdate = (req, window) => {
  const payload = serializeDAWindow(window);
  if (!payload) return;
  req.app.get("io")?.to(`user:${payload.fanId}`).to(`user:${payload.creatorId}`).emit("direct-access:updated", payload);
};

async function blockState(currentId, otherId) {
  const rows = await UserBlock.find({
    $or: [
      { blocker: currentId, blocked: otherId },
      { blocker: otherId, blocked: currentId },
    ],
  }).select("blocker").lean();
  return {
    blockedByMe: rows.some((row) => String(row.blocker) === String(currentId)),
    blockedMe: rows.some((row) => String(row.blocker) === String(otherId)),
  };
}

async function assertAllowedPair(current, otherId, { allowBlocked = false } = {}) {
  if (!mongoose.isValidObjectId(otherId)) throw new ApiError(400, "Invalid account id");
  if (current._id.equals(otherId)) throw new ApiError(400, "You cannot message yourself");
  const other = await User.findOne({ _id: otherId, status: "active" }).select(userFields);
  if (!other) throw new ApiError(404, "Account not found");
  if (!["fan", "creator"].includes(current.role) || !["fan", "creator"].includes(other.role)) throw new ApiError(403, "Messages are unavailable for this account");
  if (isApprovedCreator(other)) {
    const profile = await CreatorProfile.findOne({ user: other._id }).select("messagingEnabled").lean();
    if (profile?.messagingEnabled === false) throw new ApiError(403, "This creator is not accepting messages");
  }
  const blocks = await blockState(current._id, other._id);
  if (!allowBlocked && (blocks.blockedByMe || blocks.blockedMe)) {
    throw new ApiError(403, blocks.blockedByMe ? "Unblock this account before messaging" : "Messaging is unavailable");
  }
  return other;
}

const pairFor = (current, other) => {
  const ids = [String(current._id), String(other._id)].sort();
  if (isApprovedCreator(other) && !isApprovedCreator(current)) return { fan: current._id, creator: other._id, participants: [current._id, other._id], participantKey: ids.join(":") };
  if (isApprovedCreator(current) && !isApprovedCreator(other)) return { fan: other._id, creator: current._id, participants: [current._id, other._id], participantKey: ids.join(":") };
  return { fan: ids[0], creator: ids[1], participants: [current._id, other._id], participantKey: ids.join(":") };
};
async function assertAllowedShareRecipient(current, otherId) {
  if (!mongoose.isValidObjectId(otherId)) throw new ApiError(400, "Invalid account id");
  if (current._id.equals(otherId)) throw new ApiError(400, "You cannot message yourself");
  const other = await User.findOne({ _id: otherId, status: "active" }).select(`${userFields} creatorApprovalStatus`);
  if (!other || other.role === "admin") throw new ApiError(404, "Account not found");
  if (!["fan", "creator"].includes(current.role) || !["fan", "creator"].includes(other.role)) throw new ApiError(403, "This account cannot receive shares");
  if (isApprovedCreator(other)) {
    const profile = await CreatorProfile.findOne({ user: other._id }).select("messagingEnabled").lean();
    if (profile?.messagingEnabled === false) throw new ApiError(403, "This creator is not accepting messages");
  }
  const blocks = await blockState(current._id, other._id);
  if (blocks.blockedByMe || blocks.blockedMe) {
    throw new ApiError(403, blocks.blockedByMe ? "Unblock this account before sharing" : "Sharing is unavailable");
  }
  return other;
}

async function conversationFor(current, other) {
  return findConversationState(pairFor(current, other));
}

async function prepareConversationForSend(current, other, conversation) {
  if (!conversation || (conversation.status !== "ACTIVE" && String(conversation.requestRecipient || other._id) === String(other._id))) {
    const model = isApprovedCreator(other) ? CreatorProfile : FanProfile;
    const recipientProfile = await model.findOne({ user: other._id }).select("privacySettings").lean();
    const preferences = recipientProfile?.privacySettings || {};
    const audience = preferences.messageAudience || (preferences.allowDirectMessages === false ? "no_one" : "everyone");
    const followed = audience === "following" && await ProfileRelationship.exists({ actor: other._id, target: current._id, type: "FOLLOW" });
    if (audience === "no_one" || (audience === "following" && !followed)) throw new ApiError(403, "This account is not accepting new messages from you", "MESSAGE_PRIVACY_RESTRICTED");
  }

  const creatorRequest = !isApprovedCreator(current) && isApprovedCreator(other);
  if (creatorRequest && conversation?.status === "ACTIVE" && conversation.acceptedByCreator !== true) {
    const follows = await ProfileRelationship.exists({ actor: current._id, target: other._id, type: "FOLLOW" });
    if (!follows) conversation = await Conversation.findByIdAndUpdate(conversation._id, { $set: { status: "REQUEST", requestRecipient: other._id, requestStartedAt: new Date(), acceptedAt: null } }, { new: true });
  }
  if (!conversation) {
    const follows = Boolean(await ProfileRelationship.exists({ actor: current._id, target: other._id, type: "FOLLOW" }));
    conversation = await Conversation.create({ ...pairFor(current, other), status: follows ? "ACTIVE" : "REQUEST", acceptedAt: follows ? new Date() : null, acceptedByCreator: false, requestRecipient: follows ? null : other._id, requestStartedAt: follows ? null : new Date() });
  }
  const recipientOfRequest = conversation.requestRecipient
    ? String(conversation.requestRecipient) === String(current._id)
    : String(conversation.creator) === String(current._id);
  if (conversation.status === "REQUEST" && recipientOfRequest) throw new ApiError(403, "Accept this message request before replying");
  if (conversation.status === "DECLINED") throw new ApiError(403, "This message request was declined");
  if (conversation.status === "REQUEST") {
    const alreadySent = await Message.exists({ sender: current._id, recipient: other._id, createdAt: { $gte: conversation.requestStartedAt || conversation.createdAt } });
    if (alreadySent) throw new ApiError(409, "Wait for this account to accept your message request");
  }
  if (conversation.archivedBy?.length) {
    conversation.archivedBy = [];
    await conversation.save();
  }
  return conversation;
}

function cleanShareText(value, maxLength = 2000) {
  const clean = String(value || "").trim().replace(/\r\n/g, "\n");
  return clean.length > maxLength ? clean.slice(0, maxLength) : clean;
}

function escapeRegex(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compactPreview(value = "", maxLength = 160) {
  const clean = String(value || "").trim().replace(/\s+/g, " ");
  return clean.length > maxLength ? `${clean.slice(0, maxLength - 1).trim()}...` : clean;
}

function contentLabel(contentType = "") {
  if (contentType === "feed_post") return "post";
  if (contentType === "seen") return "Seen";
  if (contentType === "world") return "World";
  if (contentType === "experience") return "experience";
  if (contentType === "invitation") return "invitation";
  if (contentType === "ticket") return "ticket";
  if (contentType === "profile") return "profile";
  if (contentType === "story") return "story";
  return "content";
}

function normalizeShareContentInput(sharedContent = {}) {
  const contentType = String(sharedContent.contentType || "").trim();
  const contentId = String(sharedContent.contentId || "").trim();
  const allowed = new Set(["feed_post", "seen", "world", "experience", "profile", "story", "invitation", "dream", "ticket"]);
  if (!allowed.has(contentType)) throw new ApiError(400, "Unsupported shared content type");
  if (!mongoose.isValidObjectId(contentId)) throw new ApiError(400, "Invalid shared content id");
  return { contentType, contentId };
}

async function blockedIdsFor(userId) {
  const blocks = await UserBlock.find({
    $or: [{ blocker: userId }, { blocked: userId }],
  }).select("blocker blocked").lean();
  return new Set(blocks.flatMap((item) => [String(item.blocker), String(item.blocked)]));
}

function shareRecipientMatch({ current: _current, blockedIds = new Set(), ids = [], q = "" } = {}) {
  const clauses = [
    { status: "active" },
    { role: { $in: ["fan", "creator"] } },
  ];
  const excludedIds = [...blockedIds].filter(Boolean);
  if (excludedIds.length) clauses.push({ _id: { $nin: excludedIds } });
  if (ids.length) clauses.push({ _id: { $in: ids } });
  if (q) {
    const escaped = escapeRegex(q);
    clauses.push({
      $or: [
        { name: { $regex: escaped, $options: "i" } },
        { username: { $regex: escaped, $options: "i" } },
      ],
    });
  }
  return { $and: clauses };
}

async function sharedContentSnapshot(input, viewer) {
  const { contentType, contentId } = normalizeShareContentInput(input);
  if (contentType === "dream") {
    const dream = await Dream.findOne({ _id: contentId, status: { $in: ["ACTIVE", "COMPLETED"] } }).populate("creator", "name username avatar status").lean();
    if (!dream || dream.creator?.status !== "active") throw new ApiError(404, "This Dream is no longer available");
    const owner = dream.creator;
    const blocked = await UserBlock.exists({ $or: [{ blocker: viewer._id, blocked: owner._id }, { blocker: owner._id, blocked: viewer._id }] });
    if (blocked) throw new ApiError(403, "This Dream cannot be shared");
    return { contentType, contentId: dream._id, route: `/profile/${encodeURIComponent(owner.username)}?dream=${dream._id}`, title: `${dream.emoji || ""} ${dream.title}`.trim(), previewText: dream.reason, imageUrl: dream.photo?.url || "", author: { id: owner._id, name: owner.name, username: owner.username, avatarUrl: owner.avatar || "" } };
  }
  if (contentType === "ticket") {
    const owner = await User.findOne({ _id: contentId, status: "active" }).select("name username avatar memberNumber showMemberNumber createdAt role").lean();
    if (!owner || owner.role === "admin" || owner.showMemberNumber === false || !Number.isSafeInteger(owner.memberNumber) || owner.memberNumber < 1 || owner.memberNumber > 10000) throw new ApiError(404, "Ticket not available");
    const blocked = await UserBlock.exists({ $or: [{ blocker: viewer._id, blocked: owner._id }, { blocker: owner._id, blocked: viewer._id }] });
    if (blocked) throw new ApiError(403, "This ticket cannot be shared");
    const [creator, fan] = await Promise.all([CreatorProfile.findOne({ user: owner._id }).select("city").lean(), FanProfile.findOne({ user: owner._id }).select("city").lean()]);
    const city = creator?.city || fan?.city || "";
    return {
      contentType, contentId: owner._id, route: `/profile/${encodeURIComponent(owner.username)}`,
      title: `I\u2019m \u2116${owner.memberNumber.toLocaleString("en-US")} on @seen`,
      previewText: `${city ? `One of the first in ${city}` : "One of the first on @seen"} \u2014 join me`,
      ticket: { number: owner.memberNumber, city, joinedAt: owner.createdAt },
      author: { id: owner._id, name: owner.name, username: owner.username, avatarUrl: owner.avatar || "" },
    };
  }
  if (contentType === "invitation") {
    if (String(contentId) !== String(viewer._id)) throw new ApiError(403, "Only your own invitation can be sent");
    const owner = await User.findOne({ _id: contentId, status: "active" }).select("name username avatar").lean();
    if (!owner) throw new ApiError(404, "Invitation not found");
    const first = owner.name.split(/\s+/)[0];
    return { contentType, contentId: owner._id, route: `/invite/${referralCodes(owner).friend}`, title: `${first} invited you to @seen`, previewText: "Real stories from real people. Join me there.", imageUrl: owner.avatar || "", author: { id: owner._id, name: owner.name, username: owner.username, avatarUrl: owner.avatar || "" } };
  }
  if (contentType === "feed_post") {
    const post = await FeedPost.findOne({ _id: contentId, status: "published", visibility: "public", ...publicWallModerationFilter, deletedAt: null })
      .populate("author", "name username avatar isVerified role status")
      .lean();
    if (!post || post.author?.status !== "active") throw new ApiError(404, "This content is no longer available");
    const blocked = await UserBlock.exists({ $or: [{ blocker: viewer._id, blocked: post.author._id }, { blocker: post.author._id, blocked: viewer._id }] });
    if (blocked) throw new ApiError(403, "This content cannot be shared");
    return {
      contentType,
      contentId: post._id,
      route: `/posts/${post._id}`,
      title: post.context ? `${post.context}${post.location ? ` - ${post.location}` : ""}` : "Home post",
      previewText: compactPreview(post.text || "Shared a Home post"),
      imageUrl: post.media?.[0]?.url || "",
      author: { id: post.author._id, name: post.author.name, username: post.author.username, avatarUrl: post.author.avatar || "" },
    };
  }
  if (["seen", "world", "experience"].includes(contentType)) {
    const kindFilter = contentType === "seen"
      ? "SEEN"
      : contentType === "experience"
        ? "EXPERIENCE"
        : { $in: ["WORLD", "PREMIUM_WORLD"] };
    const publication = await Publication.findOne({ _id: contentId, kind: kindFilter, status: { $ne: "REMOVED" } })
      .select("+shareToken")
      .populate("creator", "name username avatar role status")
      .lean();
    const audienceAllowed = publication?.kind === "SEEN" ? await canAccessPublicationAudience(publication, viewer) : true;
    const serialized = publication ? serializePublication(publication, viewer, { audienceAllowed }) : null;
    if (!publication || !serialized || publication.creator?.status !== "active") throw new ApiError(404, "This content is no longer available");
    const blocked = await UserBlock.exists({ $or: [{ blocker: viewer._id, blocked: publication.creator._id }, { blocker: publication.creator._id, blocked: viewer._id }] });
    if (blocked) throw new ApiError(403, "This content cannot be shared");
    return {
      contentType,
      contentId: publication._id,
      route: `/${contentType === "seen" ? "seen" : contentType === "experience" ? "experience" : "world"}/${publication._id}`,
      title: compactPreview(serialized.title || contentLabel(contentType), 120),
      previewText: compactPreview(serialized.summary || serialized.description || serialized.title || ""),
      imageUrl: serialized.coverMedia?.secureUrl || "",
      author: { id: publication.creator._id, name: publication.creator.name, username: publication.creator.username, avatarUrl: publication.creator.avatar || "" },
    };
  }
  if (contentType === "profile") {
    const owner = await User.findOne({ _id: contentId, status: "active" }).select(userFields).lean();
    if (!owner || owner.role === "admin") throw new ApiError(404, "Profile not found");
    const blocked = await UserBlock.exists({ $or: [{ blocker: viewer._id, blocked: owner._id }, { blocker: owner._id, blocked: viewer._id }] });
    if (blocked) throw new ApiError(403, "This profile cannot be shared");
    return {
      contentType,
      contentId: owner._id,
      route: `/profile/${encodeURIComponent(owner.username)}`,
      title: owner.name,
      previewText: `@${owner.username} on @seen`,
      imageUrl: owner.avatar || "",
      author: { id: owner._id, name: owner.name, username: owner.username, avatarUrl: owner.avatar || "" },
    };
  }
  const story = await Story.findOne({ _id: contentId, expiresAt: { $gt: new Date() }, allowSharing: true })
    .populate("creator", "name username avatar role status")
    .lean();
  if (!story || story.creator?.status !== "active" || story.audience === "only_me") throw new ApiError(404, "Story not available to share");
  const blocked = await UserBlock.exists({ $or: [{ blocker: viewer._id, blocked: story.creator._id }, { blocker: story.creator._id, blocked: viewer._id }] });
  if (blocked) throw new ApiError(403, "This story cannot be shared");
  return {
    contentType,
    contentId: story._id,
    route: `/stories/${story._id}`,
    title: "Story",
    previewText: compactPreview(story.caption || "Shared a story"),
    imageUrl: story.image?.url || "",
    author: { id: story.creator._id, name: story.creator.name, username: story.creator.username, avatarUrl: story.creator.avatar || "" },
  };
}

async function readyStandardConversation(current, other) {
  let conversation = await conversationFor(current, other);
  if (conversation?.status === "ACTIVE" && conversation.acceptedByCreator !== true) {
    const follows = await ProfileRelationship.exists({ actor: current._id, target: other._id, type: "FOLLOW" });
    if (!follows) conversation = await Conversation.findByIdAndUpdate(conversation._id, { $set: { status: "REQUEST", requestStartedAt: new Date(), acceptedAt: null } }, { new: true });
  }
  if (!conversation) {
    const follows = await ProfileRelationship.exists({ actor: current._id, target: other._id, type: "FOLLOW" });
    conversation = await Conversation.create({ ...pairFor(current, other), status: follows ? "ACTIVE" : "REQUEST", acceptedAt: follows ? new Date() : null, acceptedByCreator: false, requestRecipient: follows ? null : other._id, requestStartedAt: follows ? null : new Date() });
  }
  if (conversation.status === "REQUEST" && String(conversation.requestRecipient) === String(current._id)) throw new ApiError(403, "Accept this message request before sharing");
  if (conversation.status === "DECLINED") throw new ApiError(403, "This message request was declined");
  if (conversation.status === "REQUEST") {
    const alreadySent = await Message.exists({ sender: current._id, recipient: other._id, createdAt: { $gte: conversation.requestStartedAt || conversation.createdAt } });
    if (alreadySent) throw new ApiError(409, "Wait for the creator to accept your message request");
  }
  return conversation;
}

async function readyShareConversation(current, other) {
  return readyStandardConversation(current, other);
}

export const listConversations = asyncHandler(async (req, res) => {
  const me = req.user._id;
  const grouped = await Message.aggregate([
    { $match: { $or: [{ sender: me }, { recipient: me }], messageChannel: { $in: ["STANDARD", null] }, directAccessWindow: null, deletedAt: null, deletedFor: { $ne: me } } },
    { $sort: { createdAt: -1, _id: -1 } },
    {
      $group: {
        _id: { $cond: [{ $eq: ["$sender", me] }, "$recipient", "$sender"] },
        lastMessage: { $first: "$$ROOT" },
        unreadCount: {
          $sum: {
            $cond: [
              { $and: [{ $eq: ["$recipient", me] }, { $eq: ["$readAt", null] }] },
              1,
              0,
            ],
          },
        },
        hasStoryReply: { $max: { $cond: [{ $ifNull: ["$storyReply.story", false] }, 1, 0] } },
      },
    },
    { $sort: { "lastMessage.createdAt": -1, "lastMessage._id": -1 } },
  ]);
  const users = await User.find({ _id: { $in: grouped.map((item) => item._id) }, status: "active" }).select(userFields).lean();
  const userById = new Map(users.map((item) => [String(item._id), item]));
  const conversationStates = await Conversation.find({ $or: [{ fan: me }, { creator: me }, { participants: me }] }).lean();
  const otherIds = grouped.map((item) => item._id);
  const [memberships, entitlements, dreamSupporterIds, priorityCalls] = await Promise.all([
    PremiumMembership.find({ creator: me, user: { $in: otherIds }, status: { $in: ["ACTIVE", "CANCEL_AT_PERIOD_END"] } }).select("user").lean(),
    WorldEntitlement.find({ creator: me, user: { $in: otherIds }, status: "ACTIVE" }).select("user publication metadata").lean(),
    DreamGift.find({ creator: me, supporter: { $in: otherIds } }).distinct("supporter"),
    CallSession.find({ priority: true, paid: true, settlementStatus: "HELD", status: { $in: ["REQUESTED", "RINGING"] }, $or: [{ caller: me }, { recipient: me }] }).sort({ createdAt: -1 }).select("caller recipient createdAt").lean(),
  ]);
  const experiencePublicationIds = await Publication.find({
    _id: { $in: entitlements.map((item) => item.publication) },
    kind: "EXPERIENCE",
  }).distinct("_id");
  const experiencePublicationSet = new Set(experiencePublicationIds.map(String));
  const memberIds = new Set(memberships.map((item) => String(item.user)));
  const experienceBuyerIds = new Set(entitlements.filter((item) => item.metadata?.publicationKind === "EXPERIENCE" || experiencePublicationSet.has(String(item.publication))).map((item) => String(item.user)));
  const dreamKeeperIds = new Set(dreamSupporterIds.map(String));
  const priorityCallByOther = new Map();
  priorityCalls.forEach((call) => {
    const otherId = String(call.caller) === String(me) ? String(call.recipient) : String(call.caller);
    if (!priorityCallByOther.has(otherId)) priorityCallByOther.set(otherId, call.createdAt);
  });
  const stateByOther = new Map(conversationStates.flatMap((item) => {
    const ids = item.participants?.length ? item.participants : [item.fan, item.creator];
    const otherId = ids.find((id) => String(id) !== String(me));
    return otherId ? [[String(otherId), item]] : [];
  }));
  const conversations = grouped.flatMap((item) => {
    const participant = userById.get(String(item._id));
    if (!participant) return [];
    return [{
      id: String(item._id),
      participant: person(participant),
      lastMessage: item.lastMessage.disappearAfterSeconds !== null && item.lastMessage.disappearAfterSeconds !== undefined ? protectedMessage(serializedMessage(item.lastMessage)) : serializedMessage(item.lastMessage),
      unreadCount: Math.max(item.unreadCount, (stateByOther.get(String(item._id))?.manualUnreadBy || []).some((id) => String(id) === String(me)) ? 1 : 0),
      manualUnread: (stateByOther.get(String(item._id))?.manualUnreadBy || []).some((id) => String(id) === String(me)),
      pinned: (stateByOther.get(String(item._id))?.pinnedBy || []).some((id) => String(id) === String(me)),
      hasStoryReply: Boolean(item.hasStoryReply),
      isUnanswered: String(item.lastMessage.sender) !== String(me),
      isWorldMember: memberIds.has(String(item._id)),
      unlockedExperience: experienceBuyerIds.has(String(item._id)),
      isDreamKeeper: dreamKeeperIds.has(String(item._id)),
      hasPriorityCall: priorityCallByOther.has(String(item._id)),
      priorityCallRequestedAt: priorityCallByOther.get(String(item._id)) || null,
      status: stateByOther.get(String(item._id))?.status || "ACTIVE",
      archived: (stateByOther.get(String(item._id))?.archivedBy || []).some((id) => String(id) === String(me)),
      muted: (stateByOther.get(String(item._id))?.mutedBy || []).some((id) => String(id) === String(me)),
      requestReceived: stateByOther.get(String(item._id))?.status === "REQUEST" && (stateByOther.get(String(item._id))?.requestRecipient
        ? String(stateByOther.get(String(item._id)).requestRecipient) === String(me)
        : String(stateByOther.get(String(item._id))?.creator) === String(me)),
    }];
  }).sort((left, right) => {
    if (left.hasPriorityCall !== right.hasPriorityCall) return left.hasPriorityCall ? -1 : 1;
    if (left.hasPriorityCall) return new Date(right.priorityCallRequestedAt).getTime() - new Date(left.priorityCallRequestedAt).getTime();
    return new Date(right.lastMessage?.createdAt || 0).getTime() - new Date(left.lastMessage?.createdAt || 0).getTime();
  });
  return sendResponse(res, 200, "Conversations fetched", { conversations });
});

export const listMessages = asyncHandler(async (req, res) => {
  const other = await assertAllowedPair(req.user, req.params.userId, { allowBlocked: true });
  const blocks = await blockState(req.user._id, other._id);
  const conversation = await conversationFor(req.user, other);
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const cursor = req.query.cursor ? String(req.query.cursor) : null;
  if (cursor && !mongoose.isValidObjectId(cursor)) throw new ApiError(400, "Invalid message cursor");
  await Message.updateMany(
    { $or: [{ sender: req.user._id, recipient: other._id }, { sender: other._id, recipient: req.user._id }], expiresAt: { $lte: new Date() }, contentPurgedAt: null },
    { $set: { body: "Disappearing message", contentPurgedAt: new Date() }, $unset: { image: 1, audio: 1, video: 1, gift: 1, sharedContent: 1, sharedAttachment: 1, storyReply: 1 } },
  );
  const requestIsForMe = conversation?.status === "REQUEST" && (conversation.requestRecipient
    ? String(conversation.requestRecipient) === String(req.user._id)
    : String(conversation.creator) === String(req.user._id));
  if (!requestIsForMe) {
    if (conversation?.manualUnreadBy?.some((id) => String(id) === String(req.user._id))) {
      conversation.manualUnreadBy.pull(req.user._id);
      await conversation.save();
    }
    const readAt = new Date();
    const result = await Message.updateMany(
      { sender: other._id, recipient: req.user._id, readAt: null },
      { $set: { readAt } },
    );
    if (result.modifiedCount > 0 && req.user.read_receipts !== false && other.read_receipts !== false) {
      await emitPrivateMessage(req.app.get("io"), other._id, "messages:read", {
        byUserId: req.user._id.toString(),
        senderId: String(other._id), recipientId: String(req.user._id),
        readAt: true,
      });
    }
  }
  const requestedWindowId = req.query.directAccessWindowId || null;
  let requestedWindow = null;
  let threadWindowIds = [];
  if (requestedWindowId) {
    validId(requestedWindowId);
    requestedWindow = await DAWindow.findOne({
      _id: requestedWindowId,
      $or: [
        { fan: req.user._id, creator: other._id },
        { fan: other._id, creator: req.user._id },
      ],
    });
    if (!requestedWindow) throw new ApiError(404, "Direct Access thread not found");
    // Paid windows for the same pair share one Direct Access history, while the
    // normal chat remains a separate STANDARD thread.
    const threadWindows = await DAWindow.find({
      fan: requestedWindow.fan,
      creator: requestedWindow.creator,
    }).sort({ createdAt: -1 });
    threadWindowIds = threadWindows.map((window) => window._id);
    requestedWindow = threadWindows.find((window) => Boolean(window.activeWindowKey))
      || threadWindows[0]
      || requestedWindow;
    if (
      ["OPEN", "ANSWERED"].includes(requestedWindow.status)
      && requestedWindow.fanMessagesUsed >= requestedWindow.fanMessageLimit
    ) {
      requestedWindow.status = "CLOSED";
      requestedWindow.closedAt ||= new Date();
      requestedWindow.activeWindowKey = undefined;
      requestedWindow.version += 1;
      await requestedWindow.save();
    }
  }
  const messageFilter = {
    $or: [{ sender: req.user._id, recipient: other._id }, { sender: other._id, recipient: req.user._id }],
    deletedFor: { $ne: req.user._id },
    ...(requestedWindow
      ? {
        $and: [{
          $or: [
            { messageChannel: "DIRECT_ACCESS", directAccessWindow: { $in: threadWindowIds } },
            { messageKind: "CREATOR_ASK", directAccessWindow: { $in: threadWindowIds } },
          ],
        }],
      }
      : { messageChannel: { $in: ["STANDARD", null] }, directAccessWindow: null }),
    ...(cursor ? { _id: { $lt: cursor } } : {}),
  };
  const rows = await Message.find(messageFilter).sort({ _id: -1 }).limit(limit + 1).populate("replyTo", "sender body deletedAt").lean();
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? String(page[page.length - 1]._id) : null;
  // Include an Activity-linked message even when it is older than the latest page.
  // The same participant/channel/deleted-for filter remains authoritative.
  if (!cursor && mongoose.isValidObjectId(req.query.focusMessageId) && !page.some((item) => String(item._id) === String(req.query.focusMessageId))) {
    const focused = await Message.findOne({ ...messageFilter, _id: req.query.focusMessageId }).populate("replyTo", "sender body deletedAt").lean();
    if (focused) { page.push(focused); page.sort((a, b) => String(b._id).localeCompare(String(a._id))); }
  }
  const participant = person(other);
  if (isApprovedCreator(other)) {
    const profile = await CreatorProfile.findOne({ user: other._id }).select("bio orbitStatus directCallEnabled").lean();
    const [otherCalls, viewerCalls] = await Promise.all([callAvailabilityForUser(other), callAvailabilityForUser(req.user)]);
    participant.typicalReplyHours = await creatorTypicalReplyHours(other._id);
    participant.statusLine = profile?.orbitStatus || "";
    participant.personalLine = profile?.bio || "";
    participant.callEnabled = Boolean(profile?.directCallEnabled && otherCalls.available && viewerCalls.available);
    participant.callsUnavailableReason = participant.callEnabled ? "" : (!otherCalls.available || !viewerCalls.available ? "Calls are unavailable in your country" : "");
  } else if (other.role === "fan") {
    const profile = await FanProfile.findOne({ user: other._id }).select("bio orbitStatus").lean();
    participant.statusLine = profile?.orbitStatus || "";
    participant.personalLine = profile?.bio || "";
  }
  return sendResponse(res, 200, "Messages fetched", {
    participant,
    messages: page.reverse().map((message) => {
      const payload = serializedMessage(message);
      // Legacy purged records may predate the persisted timer field. They are
      // still disappearing-message tombstones and must remain visible.
      if (payload.disappearAfterSeconds === null && (message.contentPurgedAt || message.openedAt || message.expiresAt)) {
        payload.disappearAfterSeconds = 0;
      }
      return payload.disappearAfterSeconds !== null ? protectedMessage(payload) : payload;
    }),
    pageInfo: {
      hasMore,
      nextCursor,
    },
    conversationStatus: conversation?.status || null,
    requestRequired: conversation?.status === "REQUEST" && !requestIsForMe,
    requestReceived: requestIsForMe,
    blockStatus: blocks,
    muted: Boolean(conversation?.mutedBy?.some((id) => String(id) === String(req.user._id))),
    directAccessWindow: serializeDAWindow(requestedWindow),
    threadType: requestedWindow ? "DIRECT_ACCESS" : "STANDARD",
  });
});

export const listChatGifts = asyncHandler(async (req, res) => {
  validId(req.query.recipientId);
  const other = await assertAllowedPair(req.user, req.query.recipientId, { allowBlocked: true });
  const gifts = await giftsForRecipient(other._id);
  const usage = await ChatGift.aggregate([
    { $match: { recipient: other._id } },
    { $group: { _id: "$gift", count: { $sum: 1 } } },
    { $sort: { count: -1, _id: 1 } },
    { $limit: 4 },
  ]);
  const counts = new Map(usage.map((item) => [String(item._id), item.count]));
  const serialized = gifts.map((gift) => ({ ...serializeGift(gift), receivedCount: counts.get(String(gift._id)) || 0 }));
  const mostGifted = serialized.filter((gift) => gift.receivedCount > 0).sort((a, b) => b.receivedCount - a.receivedCount).slice(0, 4);
  return sendResponse(res, 200, "Chat gifts fetched", { gifts: serialized, mostGifted });
});

export const sendChatGift = asyncHandler(async (req, res) => {
  await requireCountryFeature(req.user._id, "gifts");
  assertMessagingAccess(req.user);
  const other = await assertAllowedPair(req.user, req.params.userId);
  const giftId = String(req.body.giftId || "");
  const disappearAfterSeconds = disappearingSeconds(req.body.disappearAfterSeconds);
  const sourceType = String(req.body.sourceType || "DIRECT").toUpperCase() === "STORY" ? "STORY" : "DIRECT";
  const messageText = String(req.body.message || "").trim();
  if (messageText.length > 500) throw new ApiError(400, "Gift message must be 500 characters or fewer");
  const visibility = String(req.body.visibility || "EVERYONE").toUpperCase() === "RECIPIENT_ONLY" ? "RECIPIENT_ONLY" : "EVERYONE";
  const key = idempotencyKey(req.body.idempotencyKey);
  const gift = mongoose.isValidObjectId(giftId) ? await Gift.findOne({ _id: giftId, isActive: true }).lean() : null;
  if (!gift) throw new ApiError(400, "Choose an available gift");
  const conversation = await giftConversationState(pairFor(req.user, other));

  const result = await executeFinancialCommand({
    user: req.user._id,
    commandType: "SEND_CHAT_GIFT",
    idempotencyKey: key,
    requestFingerprint: fingerprint({ recipientId: String(other._id), giftId: String(gift._id), disappearAfterSeconds, sourceType, messageText, visibility }),
  }, async (session, command) => {
    if (!await giftAllowedForRecipient(other._id, gift._id, session)) throw new ApiError(409, "This person is not accepting that gift");
    const recordId = new mongoose.Types.ObjectId();
    const moved = await transferStars({ fromUser: req.user._id, toUser: other._id, amount: gift.stars, debitType: "CHAT_GIFT_DEBIT", creditType: "CHAT_GIFT_EARNING", referenceType: "CHAT_GIFT", referenceId: recordId, creator: other._id, command, idempotencyKey: key, metadata: { giftId: String(gift._id), giftName: gift.name, giftImageUrl: gift.image.url, giftSource: sourceType } }, session);
    const animation = giftAnimation(gift);
    const [chatMessage] = await Message.create([{
      _id: recordId,
      sender: req.user._id,
      recipient: other._id,
      clientMessageId: `gift:${key}`,
      body: messageText || gift.name,
      mediaType: "gift",
      gift: {
        giftId: gift._id,
        name: gift.name,
        caption: gift.caption || "",
        stars: gift.stars,
        imageUrl: gift.image.url,
        displayScale: gift.displayScale,
        imagePositionX: gift.imagePositionX || 0,
        imagePositionY: gift.imagePositionY || 0,
        ...animation,
        animationConfigured: Boolean(animation.animationConfigured),
      },
    }], { session });
const [record] = await ChatGift.create([{ _id: recordId, message: chatMessage._id, sender: req.user._id, recipient: other._id, gift: gift._id, giftName: gift.name, giftCaption: gift.caption || "", giftImageUrl: gift.image.url, giftAnimation: animation, sourceType, messageText, visibility, starsAmount: gift.stars, debitLedgerEntry: moved.debit.entry._id, creditLedgerEntry: moved.credit.entry._id, idempotencyKey: key }], { session });
    await Notification.create([{ user: other._id, type: "chat_gift", title: `${req.user.name} sent you ${gift.name} (${gift.stars} coins)`, dedupeKey: `chat-gift:${record._id}` }], { session });
return { resultReference: record._id, gift: { id: gift._id, name: gift.name, caption: gift.caption || "", stars: gift.stars, imageUrl: gift.image.url, displayScale: gift.displayScale, imagePositionX: gift.imagePositionX || 0, imagePositionY: gift.imagePositionY || 0, ...animation }, sourceType, note: messageText, visibility, wallet: safeWallet(moved.debit.wallet, command.financialMode), message: serializedMessage(chatMessage), conversationStatus: conversation?.status || null };
  });
  if (result.message) await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(result.message), participant: person(req.user), conversationStatus: result.conversationStatus || "ACTIVE" });
  await emitPrivateMessage(req.app.get("io"), other._id, "activity:updated");
  await emitPrivateMessage(req.app.get("io"), req.user._id, "activity:updated");
  return sendResponse(res, 201, "Gift sent", result);
});

export const sendMessage = asyncHandler(async (req, res) => {
  assertMessagingAccess(req.user);
  const other = await assertAllowedPair(req.user, req.params.userId);
  const body = String(req.body.body || "").trim();
  if (!body) throw new ApiError(400, "Message text is required");
  if (body.length > 2000) throw new ApiError(400, "Message must be 2000 characters or fewer");
  const clientMessageId = String(req.body.clientMessageId || "").trim();
  const disappearAfterSeconds = disappearingSeconds(req.body.disappearAfterSeconds);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$/.test(clientMessageId)) {
    throw new ApiError(400, "A valid client message id is required");
  }
  let conversation = await conversationFor(req.user, other);
  const existingMessage = await Message.findOne({ sender: req.user._id, clientMessageId }).populate("replyTo", "sender body deletedAt");
  if (existingMessage) {
    if (!existingMessage.recipient.equals(other._id) || existingMessage.body !== body || (existingMessage.disappearAfterSeconds ?? null) !== disappearAfterSeconds) {
      throw new ApiError(409, "Client message id was already used for another message");
    }
    return sendResponse(res, 200, "Message already sent", {
      message: serializedMessage(existingMessage),
      conversationStatus: conversation?.status || "ACTIVE",
      idempotentReplay: true,
    });
  }
  conversation = await prepareConversationForSend(req.user, other, conversation);
  let replyTo = null;
  if (req.body.replyToId) {
    validId(req.body.replyToId);
    replyTo = await Message.findOne({
      _id: req.body.replyToId,
      deletedAt: null,
      $nor: [{ expiresAt: { $lte: new Date() } }],
      $or: [
        { sender: req.user._id, recipient: other._id },
        { sender: other._id, recipient: req.user._id },
      ],
    }).select("sender body deletedAt");
    if (!replyTo) throw new ApiError(404, "The message you are replying to is unavailable");
  }
  let created;
  let createdNow = true;
  if (req.body.directAccessWindowId) {
    const committed = await createDirectAccessMessageAtomic({
      windowId: req.body.directAccessWindowId,
      sender: req.user,
      recipient: other,
      message: { clientMessageId, body, mediaType: "text", ppm: false, replyTo: replyTo?._id || null, disappearAfterSeconds },
    });
    created = committed.message;
    createdNow = !committed.replay;
    const directAccessWindow = committed.window;
    emitDirectAccessUpdate(req, directAccessWindow);
    if (replyTo && created.populate) await created.populate("replyTo", "sender body deletedAt");
    const payload = serializedMessage(created);
    const conversationStatus = conversation?.status || "ACTIVE";
    if (createdNow) await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus });
    return sendResponse(res, createdNow ? 201 : 200, createdNow ? "Direct Access message sent" : "Message already sent", { message: payload, conversationStatus, directAccessWindow: serializeDAWindow(directAccessWindow), idempotentReplay: !createdNow });
  }
  const directAccess = await reserveDirectAccessMessage({
    windowId: req.body.directAccessWindowId,
    sender: req.user,
    recipient: other,
  });
  try {
    created = await Message.create({ sender: req.user._id, recipient: other._id, clientMessageId, body, mediaType: "text", ppm: false, replyTo: replyTo?._id || null, disappearAfterSeconds, messageChannel: directAccess ? "DIRECT_ACCESS" : "STANDARD", directAccessWindow: directAccess?.window._id || null });
  } catch (error) {
    if (error?.code !== 11000) {
      await releaseDirectAccessMessageReservation(directAccess);
      throw error;
    }
    created = await Message.findOne({ sender: req.user._id, clientMessageId });
    if (!created) {
      await releaseDirectAccessMessageReservation(directAccess);
      throw error;
    }
    await releaseDirectAccessMessageReservation(directAccess);
    createdNow = false;
  }
  let directAccessWindow = directAccess?.window || null;
  if (createdNow) directAccessWindow = await settleDirectAccessReply(directAccess, req.user);
  if (createdNow) void screenOffPlatform({ user: req.user, text: body, scope: "MESSAGE", surface: "direct message", target: { message: created._id } }); // B1
  emitDirectAccessUpdate(req, directAccessWindow);
  if (replyTo) await created.populate("replyTo", "sender body deletedAt");
  const payload = serializedMessage(created);
  const conversationStatus = conversation?.status || "ACTIVE";
  if (createdNow) {
    await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus });
  }
  return sendResponse(res, createdNow ? 201 : 200, createdNow ? conversationStatus === "REQUEST" ? "Message request sent" : "Message sent" : "Message already sent", { message: payload, conversationStatus, directAccessWindow: serializeDAWindow(directAccessWindow), idempotentReplay: !createdNow });
});

export const sendVoiceMessage = asyncHandler(async (req, res) => {
  assertMessagingAccess(req.user);
  const other = await assertAllowedPair(req.user, req.params.userId);
  if (!req.file?.buffer) throw new ApiError(400, "A voice recording is required");
  const clientMessageId = String(req.body.clientMessageId || "").trim();
  const disappearAfterSeconds = disappearingSeconds(req.body.disappearAfterSeconds);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$/.test(clientMessageId)) throw new ApiError(400, "A valid client message id is required");
  const existing = await Message.findOne({ sender: req.user._id, clientMessageId });
  if (existing) return sendResponse(res, 200, "Voice message already sent", { message: serializedMessage(existing), idempotentReplay: true });
  let conversation = await conversationFor(req.user, other);
  conversation = await prepareConversationForSend(req.user, other, conversation);
  let waveform = [];
  try { waveform = JSON.parse(req.body.waveform || "[]"); } catch { throw new ApiError(400, "Invalid voice waveform"); }
  waveform = Array.isArray(waveform) ? waveform.slice(0, 48).map((value) => Math.min(1, Math.max(0.08, Number(value) || 0.08))) : [];
  const audio = await uploadMessageVoice({ buffer: req.file.buffer, senderId: req.user._id });
  if (req.body.directAccessWindowId) {
    const committed = await createDirectAccessMessageAtomic({ windowId: req.body.directAccessWindowId, sender: req.user, recipient: other, message: { clientMessageId, body: "Voice message", mediaType: "audio", ppm: false, audio: { ...audio, waveform }, disappearAfterSeconds } });
    emitDirectAccessUpdate(req, committed.window);
    const payload = serializedMessage(committed.message);
    if (!committed.replay) await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus: conversation.status });
    return sendResponse(res, committed.replay ? 200 : 201, committed.replay ? "Voice message already sent" : "Voice message sent", { message: payload, conversationStatus: conversation.status, directAccessWindow: serializeDAWindow(committed.window), idempotentReplay: committed.replay });
  }
  const directAccess = await reserveDirectAccessMessage({ windowId: req.body.directAccessWindowId, sender: req.user, recipient: other });
  let created;
  try {
    created = await Message.create({ sender: req.user._id, recipient: other._id, clientMessageId, body: "Voice message", mediaType: "audio", ppm: false, audio: { ...audio, waveform }, disappearAfterSeconds, messageChannel: directAccess ? "DIRECT_ACCESS" : "STANDARD", directAccessWindow: directAccess?.window._id || null });
  } catch (error) {
    await releaseDirectAccessMessageReservation(directAccess);
    throw error;
  }
  const directAccessWindow = await settleDirectAccessReply(directAccess, req.user);
  emitDirectAccessUpdate(req, directAccessWindow);
  const payload = serializedMessage(created);
  await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus: conversation.status });
  return sendResponse(res, 201, conversation.status === "REQUEST" ? "Voice-message request sent" : "Voice message sent", { message: payload, conversationStatus: conversation.status, directAccessWindow: serializeDAWindow(directAccessWindow) });
});

export const sendVideoNote = asyncHandler(async (req, res) => {
  assertMessagingAccess(req.user);
  const other = await assertAllowedPair(req.user, req.params.userId);
  if (!req.file?.buffer) throw new ApiError(400, "A video note is required");
  const clientMessageId = String(req.body.clientMessageId || "").trim();
  const disappearAfterSeconds = disappearingSeconds(req.body.disappearAfterSeconds);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$/.test(clientMessageId)) throw new ApiError(400, "A valid client message id is required");
  const existing = await Message.findOne({ sender: req.user._id, clientMessageId });
  if (existing) return sendResponse(res, 200, "Video note already sent", { message: serializedMessage(existing), idempotentReplay: true });
  let conversation = await conversationFor(req.user, other);
  conversation = await prepareConversationForSend(req.user, other, conversation);
  const video = await uploadMessageVideo({ buffer: req.file.buffer, senderId: req.user._id });
  if (req.body.directAccessWindowId) {
    const committed = await createDirectAccessMessageAtomic({ windowId: req.body.directAccessWindowId, sender: req.user, recipient: other, message: { clientMessageId, body: "Video note", mediaType: "video", ppm: false, video, disappearAfterSeconds } });
    emitDirectAccessUpdate(req, committed.window);
    const payload = serializedMessage(committed.message);
    if (!committed.replay) await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus: conversation.status });
    return sendResponse(res, committed.replay ? 200 : 201, committed.replay ? "Video note already sent" : "Video note sent", { message: payload, conversationStatus: conversation.status, directAccessWindow: serializeDAWindow(committed.window), idempotentReplay: committed.replay });
  }
  const directAccess = await reserveDirectAccessMessage({ windowId: req.body.directAccessWindowId, sender: req.user, recipient: other });
  let created;
  try {
    created = await Message.create({ sender: req.user._id, recipient: other._id, clientMessageId, body: "Video note", mediaType: "video", ppm: false, video, disappearAfterSeconds, messageChannel: directAccess ? "DIRECT_ACCESS" : "STANDARD", directAccessWindow: directAccess?.window._id || null });
  } catch (error) {
    await releaseDirectAccessMessageReservation(directAccess);
    throw error;
  }
  const directAccessWindow = await settleDirectAccessReply(directAccess, req.user);
  emitDirectAccessUpdate(req, directAccessWindow);
  const payload = serializedMessage(created);
  await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus: conversation.status });
  return sendResponse(res, 201, conversation.status === "REQUEST" ? "Video-note request sent" : "Video note sent", { message: payload, conversationStatus: conversation.status, directAccessWindow: serializeDAWindow(directAccessWindow) });
});

export const sendImageMessage = asyncHandler(async (req, res) => {
  assertMessagingAccess(req.user);
  const other = await assertAllowedPair(req.user, req.params.userId);
  if (!req.file?.buffer) throw new ApiError(400, "An image is required");
  const clientMessageId = String(req.body.clientMessageId || "").trim();
  const disappearAfterSeconds = disappearingSeconds(req.body.disappearAfterSeconds);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,99}$/.test(clientMessageId)) throw new ApiError(400, "A valid client message id is required");
  const caption = String(req.body.caption || "").trim();
  if (caption.length > 2000) throw new ApiError(400, "Image caption must be 2,000 characters or fewer");
  const existing = await Message.findOne({ sender: req.user._id, clientMessageId });
  if (existing) return sendResponse(res, 200, "Image already sent", { message: serializedMessage(existing), idempotentReplay: true });

  let conversation = await conversationFor(req.user, other);
  conversation = await prepareConversationForSend(req.user, other, conversation);
  const image = await uploadMessageImage({ buffer: req.file.buffer, senderId: req.user._id });
  if (req.body.directAccessWindowId) {
    const committed = await createDirectAccessMessageAtomic({ windowId: req.body.directAccessWindowId, sender: req.user, recipient: other, message: { clientMessageId, body: caption || "Image", mediaType: "image", image, disappearAfterSeconds } });
    emitDirectAccessUpdate(req, committed.window);
    const payload = serializedMessage(committed.message);
    if (!committed.replay) await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus: conversation.status });
    return sendResponse(res, committed.replay ? 200 : 201, committed.replay ? "Image already sent" : "Image sent", { message: payload, conversationStatus: conversation.status, directAccessWindow: serializeDAWindow(committed.window), idempotentReplay: committed.replay });
  }
  const directAccess = await reserveDirectAccessMessage({ windowId: req.body.directAccessWindowId, sender: req.user, recipient: other });
  let created;
  try {
    created = await Message.create({ sender: req.user._id, recipient: other._id, clientMessageId, body: caption || "Image", mediaType: "image", image, disappearAfterSeconds, messageChannel: directAccess ? "DIRECT_ACCESS" : "STANDARD", directAccessWindow: directAccess?.window._id || null });
  } catch (error) {
    await releaseDirectAccessMessageReservation(directAccess);
    throw error;
  }
  const directAccessWindow = await settleDirectAccessReply(directAccess, req.user);
  emitDirectAccessUpdate(req, directAccessWindow);
  const payload = serializedMessage(created);
  await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus: conversation.status });
  return sendResponse(res, 201, conversation.status === "REQUEST" ? "Image-message request sent" : "Image sent", { message: payload, conversationStatus: conversation.status, directAccessWindow: serializeDAWindow(directAccessWindow) });
});

export const openDisappearingMessage = asyncHandler(async (req, res) => {
  validId(req.params.messageId);
  const now = new Date();
  const baseFilter = { _id: req.params.messageId, recipient: req.user._id, contentPurgedAt: null, $nor: [{ expiresAt: { $lte: now } }] };
  // Claim view-once content atomically. Only the first request can receive it,
  // including across double taps, multiple devices, or concurrent clients.
  let message = await Message.findOneAndUpdate(
    { ...baseFilter, disappearAfterSeconds: 0, openedAt: null },
    { $set: { openedAt: now, expiresAt: new Date(now.getTime() + 5 * 60 * 1000) } },
    { new: true },
  );
  if (!message) {
    message = await Message.findOne({ ...baseFilter, disappearAfterSeconds: { $in: [3, 10, 30] } });
    if (!message) throw new ApiError(404, "This disappearing message is no longer available");
    if (!message.openedAt) {
      message.openedAt = now;
      message.expiresAt = new Date(now.getTime() + message.disappearAfterSeconds * 1000);
      await message.save();
    }
  }
  await emitPrivateMessage(req.app.get("io"), message.sender, "message:disappearing-opened", { messageId: String(message._id), openedAt: message.openedAt, expiresAt: message.expiresAt });
  return sendResponse(res, 200, "Disappearing message opened", { message: serializedMessage(message) });
});

export const consumeDisappearingMessage = asyncHandler(async (req, res) => {
  validId(req.params.messageId);
  const message = await Message.findOne({ _id: req.params.messageId, recipient: req.user._id, disappearAfterSeconds: 0 });
  if (!message) throw new ApiError(404, "Disappearing message not found");
  message.expiresAt = new Date();
  message.contentPurgedAt = new Date();
  message.body = "Disappearing message";
  message.image = undefined;
  message.audio = undefined;
  message.video = undefined;
  message.gift = undefined;
  message.sharedContent = undefined;
  await message.save();
  await emitPrivateMessage(req.app.get("io"), message.sender, "message:disappearing-opened", {
    messageId: String(message._id),
    openedAt: message.openedAt,
    expiresAt: message.expiresAt,
  });
  return sendResponse(res, 200, "Disappearing message consumed", {
    message: protectedMessage(serializedMessage(message)),
  });
});

export const deleteMessage = asyncHandler(async (req, res) => {
  validId(req.params.messageId);
  const scope = String(req.query.scope || "me").toLowerCase();
  if (!["me", "everyone"].includes(scope)) throw new ApiError(400, "Invalid delete scope");
  const message = await Message.findOne({
    _id: req.params.messageId,
    $or: [{ sender: req.user._id }, { recipient: req.user._id }],
  });
  if (!message) throw new ApiError(404, "Message not found");
  if (scope === "me") {
    if (!message.deletedFor.some((userId) => userId.equals(req.user._id))) {
      message.deletedFor.push(req.user._id);
      await message.save();
    }
    const payload = { messageId: String(message._id), hiddenForUserId: String(req.user._id) };
    await emitPrivateMessage(req.app.get("io"), req.user._id, "message:hidden", payload);
    return sendResponse(res, 200, "Message deleted for you", payload);
  }
  if (!message.sender.equals(req.user._id) || message.deletedAt) {
    throw new ApiError(403, "Only the sender can unsend this message");
  }
  message.deletedAt = new Date();
  message.reactions = [];
  await message.save();
  const payload = { messageId: String(message._id), deletedAt: message.deletedAt, message: serializedMessage(message) };
  req.app.get("io")?.to(`user:${message.sender}`).to(`user:${message.recipient}`).emit("message:deleted", payload);
  return sendResponse(res, 200, "Message unsent", payload);
});

export const deleteConversation = asyncHandler(async (req, res) => {
  const other = await assertAllowedPair(req.user, req.params.userId, { allowBlocked: true });
  const result = await Message.updateMany(
    {
      $or: [
        { sender: req.user._id, recipient: other._id },
        { sender: other._id, recipient: req.user._id },
      ],
      deletedFor: { $ne: req.user._id },
    },
    { $addToSet: { deletedFor: req.user._id } },
  );
  const payload = {
    otherUserId: String(other._id),
    hiddenForUserId: String(req.user._id),
    hiddenMessageCount: result.modifiedCount,
  };
  await emitPrivateMessage(req.app.get("io"), req.user._id, "conversation:hidden", payload);
  return sendResponse(res, 200, "Conversation deleted for you", payload);
});

export const archiveConversation = asyncHandler(async (req, res) => {
  const other = await assertAllowedPair(req.user, req.params.userId, { allowBlocked: true });
  const conversation = await conversationFor(req.user, other);
  if (!conversation) throw new ApiError(404, "Conversation not found");
  const archived = req.body.archived !== false;
  if (archived) conversation.archivedBy.addToSet(req.user._id);
  else conversation.archivedBy.pull(req.user._id);
  await conversation.save();
  return sendResponse(res, 200, archived ? "Conversation archived" : "Conversation unarchived", { archived });
});

export const muteConversation = asyncHandler(async (req, res) => {
  const other = await assertAllowedPair(req.user, req.params.userId, { allowBlocked: true });
  const conversation = await conversationFor(req.user, other);
  if (!conversation) throw new ApiError(404, "Conversation not found");
  const muted = req.body.muted !== false;
  if (muted) conversation.mutedBy.addToSet(req.user._id);
  else conversation.mutedBy.pull(req.user._id);
  await conversation.save();
  return sendResponse(res, 200, muted ? "Conversation muted" : "Conversation unmuted", { muted });
});

export const updateConversationState = asyncHandler(async (req, res) => {
  const other = await assertAllowedPair(req.user, req.params.userId, { allowBlocked: true });
  const conversation = await conversationFor(req.user, other);
  if (!conversation) throw new ApiError(404, "Conversation not found");
  if (typeof req.body.pinned === "boolean") req.body.pinned ? conversation.pinnedBy.addToSet(req.user._id) : conversation.pinnedBy.pull(req.user._id);
  if (typeof req.body.manualUnread === "boolean") {
    req.body.manualUnread ? conversation.manualUnreadBy.addToSet(req.user._id) : conversation.manualUnreadBy.pull(req.user._id);
    if (!req.body.manualUnread) await Message.updateMany({ sender: other._id, recipient: req.user._id, readAt: null }, { $set: { readAt: new Date() } });
  }
  await conversation.save();
  return sendResponse(res, 200, "Conversation state updated", {
    pinned: conversation.pinnedBy.some((id) => String(id) === String(req.user._id)),
    manualUnread: conversation.manualUnreadBy.some((id) => String(id) === String(req.user._id)),
  });
});

export const forwardMessage = asyncHandler(async (req, res) => {
  validId(req.params.messageId);
  const source = await Message.findOne({ _id: req.params.messageId, deletedAt: null, $nor: [{ expiresAt: { $lte: new Date() } }], $or: [{ sender: req.user._id }, { recipient: req.user._id }] }).lean();
  if (!source) throw new ApiError(404, "Message not found");
  if (source.mediaType === "gift") throw new ApiError(409, "Financial gift messages cannot be forwarded");
  const targets = Array.isArray(req.body.targets) ? req.body.targets.slice(0, 20) : [];
  if (!targets.length) throw new ApiError(400, "Choose at least one conversation");
  const results = [];
  for (const target of targets) {
    if (target.type === "group") {
      const group = await GroupConversation.findOne({ _id: target.id, members: req.user._id, deletedAt: null });
      if (!group) throw new ApiError(404, "Forwarding group not found");
      const forwarded = await GroupMessage.create({ group: group._id, sender: req.user._id, body: source.body, forwardedFrom: source._id, readBy: [{ user: req.user._id }] });
      group.archivedBy = [];
      await group.save();
      const payload = { id: String(forwarded._id), groupId: String(group._id), senderId: String(req.user._id), body: forwarded.body, forwarded: true, reactions: [], createdAt: forwarded.createdAt };
      for (const memberId of group.members) await emitPrivateMessage(req.app.get("io"), memberId, "group:message", { groupId: String(group._id), message: payload });
      results.push({ type: "group", id: String(group._id), message: payload });
      continue;
    }
    const other = await assertAllowedPair(req.user, target.id);
    let conversation = await conversationFor(req.user, other);
    conversation = await prepareConversationForSend(req.user, other, conversation);
    const forwarded = await Message.create({ sender: req.user._id, recipient: other._id, body: source.body, mediaType: source.mediaType, image: source.image, audio: source.audio, video: source.video, sharedAttachment: source.sharedAttachment, forwardedFrom: source._id });
    const payload = serializedMessage(forwarded);
    await emitPrivateMessage(req.app.get("io"), other._id, "message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus: conversation.status });
    results.push({ type: "direct", id: String(other._id), message: payload });
  }
  return sendResponse(res, 201, "Message forwarded", { results });
});

import { normalizeReportReason } from "../constants/reportConstants.js";
import { screenOffPlatform } from "../services/offPlatformFilterService.js";
function reportInput(req) {
  const reason = normalizeReportReason(req.body.reason, "");
  const details = String(req.body.details || "").trim();
  if (!reason) throw new ApiError(400, "Select a valid report reason");
  if (details.length > 1000) throw new ApiError(400, "Report details must be 1,000 characters or fewer");
  return { reason, details };
}

export const reportMessage = asyncHandler(async (req, res) => {
  validId(req.params.messageId);
  const message = await Message.findOne({
    _id: req.params.messageId,
    deletedAt: null, contentPurgedAt: null,
    $nor: [{ expiresAt: { $lte: new Date() } }],
    $or: [{ sender: req.user._id }, { recipient: req.user._id }],
  }).lean();
  if (!message) throw new ApiError(404, "Message not found");
  const reportedUser = String(message.sender) === String(req.user._id) ? message.recipient : message.sender;
  if ((message.deletedFor || []).some(id => String(id) === String(req.user._id))) throw new ApiError(404, "Message not found");
  if (await MessageReport.exists({scope:"MESSAGE",message:message._id,reporter:req.user._id})) throw new ApiError(409,"You already reported this message");
  const input = reportInput(req);
    const pair = { deletedAt:null, contentPurgedAt:null, deletedFor:{$ne:req.user._id}, $nor:[{expiresAt:{$lte:new Date()}}], $or: [{ sender: message.sender, recipient: message.recipient }, { sender: message.recipient, recipient: message.sender }] };
    const [before, after] = await Promise.all([Message.find({ ...pair, createdAt: { $lte: message.createdAt } }).sort({ createdAt: -1 }).limit(4).lean(), Message.find({ ...pair, createdAt: { $gt: message.createdAt } }).sort({ createdAt: 1 }).limit(3).lean()]);
    const context = [...before.reverse(), ...after].map((item) => ({ ...messageEvidenceRow(item), reported: String(item._id) === String(message._id) }));
  try {
    const report = await MessageReport.create({
      reporter: req.user._id,
      reportedUser,
      scope: "MESSAGE",
      message: message._id,
      ...input,
      snapshot: {
        frozenAt: new Date(),
        ...messageEvidenceRow(message),
        senderId: String(message.sender),
        recipientId: String(message.recipient),
        body: message.body,
        mediaType: message.mediaType,
        image: message.image,
        audio: message.audio,
        video: message.video,
        createdAt: message.createdAt,
        deletedAt: message.deletedAt,
          context,
      },
    });
    return sendResponse(res, 201, "Report received", { reportId: String(report._id), status: report.status });
  } catch (error) {
    if (error?.code === 11000) throw new ApiError(409, "You already reported this message");
    throw error;
  }
});

export const reportConversation = asyncHandler(async (req, res) => {
  const other = await assertAllowedPair(req.user, req.params.userId, { allowBlocked: true });
  const input = reportInput(req);
  const rows = await Message.find({
    deletedAt:null, contentPurgedAt:null, deletedFor:{$ne:req.user._id}, $nor:[{expiresAt:{$lte:new Date()}}],
    $or: [{ sender: req.user._id, recipient: other._id }, { sender: other._id, recipient: req.user._id }],
    }).sort({ _id: -1 }).limit(7).lean();
  if (!rows.length) throw new ApiError(404, "Conversation not found");
  const report = await MessageReport.create({
    reporter: req.user._id,
    reportedUser: other._id,
    scope: "CONVERSATION",
    ...input,
    snapshot: {
      frozenAt: new Date(),
      participantIds: [String(req.user._id), String(other._id)],
      messages: rows.reverse().map((message) => ({
        ...messageEvidenceRow(message),
        senderId: String(message.sender),
        body: message.body,
        mediaType: message.mediaType,
        createdAt: message.createdAt,
        deletedAt: message.deletedAt,
      })),
    },
  });
  return sendResponse(res, 201, "Conversation report received", { reportId: String(report._id), status: report.status });
});

export const blockMessageAccount = asyncHandler(async (req, res) => {
  const other = await assertAllowedPair(req.user, req.params.userId, { allowBlocked: true });
  await UserBlock.updateOne(
    { blocker: req.user._id, blocked: other._id },
    { $setOnInsert: { blocker: req.user._id, blocked: other._id } },
    { upsert: true },
  );
  const payload = { otherUserId: String(req.user._id), blocked: true };
  await emitPrivateMessage(req.app.get("io"), other._id, "account:block", payload);
  return sendResponse(res, 200, "Account blocked", { blockedByMe: true, blockedMe: false });
});

export const unblockMessageAccount = asyncHandler(async (req, res) => {
  validId(req.params.userId);
  const result = await UserBlock.deleteOne({ blocker: req.user._id, blocked: req.params.userId });
  if (!result.deletedCount) throw new ApiError(404, "Blocked account not found");
  await emitPrivateMessage(req.app.get("io"), req.params.userId, "account:block", { otherUserId: String(req.user._id), blocked: false });
  return sendResponse(res, 200, "Account unblocked", { blockedByMe: false });
});

async function reactionMessage(req) {
  assertMessagingAccess(req.user);
  validId(req.params.messageId);
  const message = await Message.findOne({
    _id: req.params.messageId,
    deletedAt: null,
    $nor: [{ expiresAt: { $lte: new Date() } }],
    $or: [{ sender: req.user._id }, { recipient: req.user._id }],
  });
  if (!message) throw new ApiError(404, "Message not found");
  const otherId = message.sender.equals(req.user._id) ? message.recipient : message.sender;
  const blocks = await blockState(req.user._id, otherId);
  if (blocks.blockedByMe || blocks.blockedMe) throw new ApiError(403, "Message reactions are unavailable");
  return message;
}

function emitReaction(req, message) {
  const payload = {
    messageId: String(message._id),
    reactions: message.reactions.map((reaction) => ({ userId: String(reaction.user), emoji: reaction.emoji })),
  };
  const io = req.app.get("io");
  io?.to(`user:${message.sender}`).to(`user:${message.recipient}`).emit("message:reaction", payload);
  return payload;
}

export const setMessageReaction = asyncHandler(async (req, res) => {
  const emoji = String(req.body.emoji || "");
  if (!isGlobalReaction(emoji)) throw new ApiError(400, "Unsupported message reaction");
  const message = await reactionMessage(req);
  message.reactions = message.reactions.filter((reaction) => !reaction.user.equals(req.user._id));
  message.reactions.push({ user: req.user._id, emoji, reactedAt: new Date() });
  await message.save();
  return sendResponse(res, 200, "Message reaction saved", emitReaction(req, message));
});

export const removeMessageReaction = asyncHandler(async (req, res) => {
  const message = await reactionMessage(req);
  message.reactions = message.reactions.filter((reaction) => !reaction.user.equals(req.user._id));
  await message.save();
  return sendResponse(res, 200, "Message reaction removed", emitReaction(req, message));
});

export const acceptMessageRequest = asyncHandler(async (req, res) => {
  validId(req.params.userId);
  const conversation = await Conversation.findOneAndUpdate(
    { status: "REQUEST", $or: [{ requestRecipient: req.user._id, participants: req.params.userId }, { creator: req.user._id, fan: req.params.userId }] },
    { $set: { status: "ACTIVE", acceptedAt: new Date(), acceptedByCreator: true, declinedAt: null } },
    { new: true },
  );
  if (!conversation) throw new ApiError(404, "Message request not found");
  await emitPrivateMessage(req.app.get("io"), req.params.userId, "conversation:status", { otherUserId: req.user._id.toString(), status: "ACTIVE" });
  return sendResponse(res, 200, "Message request accepted", { status: conversation.status });
});

export const declineMessageRequest = asyncHandler(async (req, res) => {
  validId(req.params.userId);
  const conversation = await Conversation.findOneAndUpdate(
    { status: "REQUEST", $or: [{ requestRecipient: req.user._id, participants: req.params.userId }, { creator: req.user._id, fan: req.params.userId }] },
    { $set: { status: "DECLINED", declinedAt: new Date() } },
    { new: true },
  );
  if (!conversation) throw new ApiError(404, "Message request not found");
  await emitPrivateMessage(req.app.get("io"), req.params.userId, "conversation:status", { otherUserId: req.user._id.toString(), status: "DECLINED" });
  return sendResponse(res, 200, "Message request declined", { status: conversation.status });
});

export const listShareRecipients = asyncHandler(async (req, res) => {
  assertMessagingAccess(req.user);
  const q = String(req.query.q || "").trim().slice(0, 80);
  const limit = Math.min(Math.max(Number(req.query.limit) || 8, 1), 30);
  const blockedIds = await blockedIdsFor(req.user._id);
  blockedIds.add(String(req.user._id));
  const reasonById = new Map();
  const candidateIds = [];
  const addCandidate = (id, reason) => {
    const key = String(id);
    if (!key || blockedIds.has(key) || reasonById.has(key)) return;
    reasonById.set(key, reason);
    candidateIds.push(id);
  };

  const conversationFilter = req.user.role === "creator"
    ? { creator: req.user._id, status: "ACTIVE" }
    : { fan: req.user._id, status: { $in: ["ACTIVE", "REQUEST"] } };
  const conversations = await Conversation.find(conversationFilter).sort({ updatedAt: -1 }).limit(40).lean();
  conversations.forEach((conversation) => addCandidate(req.user.role === "creator" ? conversation.fan : conversation.creator, "Recent chat"));

  const following = await ProfileRelationship.find({ actor: req.user._id, type: "FOLLOW" }).sort({ createdAt: -1 }).limit(60).lean();
  following.forEach((row) => addCandidate(row.target, "Following"));

  if (req.user.role === "creator") {
    const fanFollowers = await ProfileRelationship.find({ target: req.user._id, type: "FOLLOW" }).sort({ createdAt: -1 }).limit(60).lean();
    const activeFanIds = new Set(conversations.map((conversation) => String(conversation.fan)));
    fanFollowers.forEach((row) => {
      if (activeFanIds.has(String(row.actor))) addCandidate(row.actor, "Follows you");
    });
  }

  if (q || candidateIds.length < limit) {
    const searchUsers = await User.find(shareRecipientMatch({ current: req.user, blockedIds, q }))
      .select(userFields)
      .sort({ isVerified: -1, role: 1, name: 1 })
      .limit(30)
      .lean();
    searchUsers.forEach((user) => addCandidate(user._id, q ? "Search result" : "Suggested"));
  }

  const users = await User.find(shareRecipientMatch({ current: req.user, blockedIds, ids: candidateIds, q })).select(userFields).lean();
  const userById = new Map(users.map((user) => [String(user._id), user]));
  let people = candidateIds
    .map((id) => userById.get(String(id)))
    .filter(Boolean);
  const creatorIds = people.filter((user) => user.role === "creator").map((user) => user._id);
  if (creatorIds.length) {
    const profiles = await CreatorProfile.find({ user: { $in: creatorIds }, messagingEnabled: { $ne: false } }).select("user").lean();
    const enabled = new Set(profiles.map((profile) => String(profile.user)));
    people = people.filter((user) => user.role !== "creator" || enabled.has(String(user._id)));
  }
  if (req.user.role === "creator") {
    const activeConversationFanIds = new Set(conversations.map((conversation) => String(conversation.fan)));
    people = people.filter((user) => user.role === "creator" || activeConversationFanIds.has(String(user._id)));
  }
  return sendResponse(res, 200, "Share recipients fetched", {
    people: people.slice(0, limit).map((user) => person(user, reasonById.get(String(user._id)) || "Suggested")),
  });
});

export const sendSharedContent = asyncHandler(async (req, res) => {
  assertMessagingAccess(req.user);
  const rawRecipientIds = Array.isArray(req.body.recipientIds) ? req.body.recipientIds : [];
  const recipientIds = [...new Set(rawRecipientIds.map((id) => String(id || "").trim()).filter(Boolean))].slice(0, 10);
  if (!recipientIds.length) throw new ApiError(400, "Select at least one recipient");
  if (rawRecipientIds.length > 10 || recipientIds.length > 10) throw new ApiError(400, "You can share with up to 10 people at once");
  recipientIds.forEach(validId);
  const text = cleanShareText(req.body.text);
  if (text.length > 2000) throw new ApiError(400, "Message must be 2000 characters or fewer");
  const snapshot = await sharedContentSnapshot(req.body.sharedContent, req.user);
  const sent = [];
  const failed = [];
  const io = req.app.get("io");

  for (const recipientId of recipientIds) {
    try {
      const other = await assertAllowedShareRecipient(req.user, recipientId);
      const conversation = await readyShareConversation(req.user, other);
      const body = text || (snapshot.contentType === "invitation" ? `\u21aa Link \u2014 ${snapshot.title}` : `Shared a ${contentLabel(snapshot.contentType)}`);
      const clientMessageId = `share:${Date.now()}:${Math.random().toString(36).slice(2, 12)}`;
      const created = await Message.create({
        sender: req.user._id,
        recipient: other._id,
        clientMessageId,
        body,
        mediaType: "text",
        ppm: false,
        messageChannel: "STANDARD",
        directAccessWindow: null,
        sharedContent: snapshot,
      });
      const payload = serializedMessage(created);
      const conversationStatus = conversation?.status || "ACTIVE";
      io?.to(`user:${other._id}`).emit("message:new", { message: protectedMessage(payload), participant: person(req.user), conversationStatus });
      sent.push({ recipientId: String(other._id), conversationId: conversation ? String(conversation._id) : null, threadId: String(other._id), message: payload, conversationStatus });
    } catch (error) {
      failed.push({ recipientId, message: error.message || "Could not send" });
    }
  }

  if (!sent.length) throw new ApiError(400, failed[0]?.message || "Could not share this content");
  let privateShareCount;
  if (["feed_post", "seen"].includes(snapshot.contentType)) {
    try { ({ privateShareCount } = await recordPrivateShare({ user: req.user, contentType: snapshot.contentType, contentId: snapshot.contentId, route: "CHAT" })); } catch { privateShareCount = undefined; }
  }
  return sendResponse(res, failed.length ? 207 : 201, failed.length ? "Some shares could not be sent" : "Shared content sent", { sent, failed, privateShareCount });
});

export const searchMessagePeople = asyncHandler(async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 80);
  const match = { _id: { $ne: req.user._id }, status: "active", role: { $in: ["fan", "creator"] } };
  if (q) {
    const safe = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    match.$or = [{ name: { $regex: safe, $options: "i" } }, { username: { $regex: safe, $options: "i" } }];
  }
  const users = await User.find(match).select(userFields).sort({ isVerified: -1, name: 1 }).limit(30).lean();
  const blocks = await UserBlock.find({
    $or: [{ blocker: req.user._id }, { blocked: req.user._id }],
  }).select("blocker blocked").lean();
  const blockedIds = new Set(blocks.flatMap((item) => [String(item.blocker), String(item.blocked)]));
  const disabledProfiles = await CreatorProfile.find({ user: { $in: users.map((user) => user._id) }, messagingEnabled: false }).select("user").lean();
  const disabled = new Set(disabledProfiles.map((profile) => profile.user.toString()));
  return sendResponse(res, 200, "People fetched", { people: users.filter((user) => !disabled.has(user._id.toString()) && !blockedIds.has(user._id.toString())).map(person) });
});
