import { notifyPrivacyRefresh } from "../services/responsePrivacyService.js";
import { serializeProfileStatus } from "../services/statusService.js";
import Conversation from "../models/Conversation.js";
import GroupConversation from "../models/GroupConversation.js";
import mongoose from "mongoose";
import UsernameReservation from "../models/UsernameReservation.js";
import AdminProfile from "../models/AdminProfile.js";
import CreatorProfile from "../models/CreatorProfile.js";
import FanProfile from "../models/FanProfile.js";
import PublicationPreference from "../models/PublicationPreference.js";
import User from "../models/User.js";
import Referral from "../models/Referral.js";
import InvitationFan from "../models/InvitationFan.js";
import { referralCodes } from "../services/referralService.js";
import { profileAccountType, profileCategory } from "../constants/profileCategoryConstants.js";
import { validateProfileAccountType } from "../validators/profileAccountTypeValidator.js";
import { requireCountryFeature } from "../services/monetizationService.js";
import UserBlock from "../models/UserBlock.js";
import Content from "../models/Content.js";
import Gift from "../models/Gift.js";
import GiftCategory from "../models/GiftCategory.js";
import GiftPreference from "../models/GiftPreference.js";
import { serializeGift } from "../services/giftPreferenceService.js";
import { serializeContent } from "../services/contentAccessService.js";
import { deleteStoredFile, storeFile } from "../services/storageService.js";
import ApiError from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendResponse } from "../utils/response.js";
import {
  normalizeUsername,
  validateRoleProfilePayload,
  validateSettingsPayload,
  validateUsername,
} from "../validators/profileValidator.js";
import { normalizePhone } from "../validators/authValidator.js";
import { protectVerifiedHandle, requireUsernameAvailable, usernameConflict } from "../services/usernameProtectionService.js";
import { screenOffPlatform } from "../services/offPlatformFilterService.js";

const profileModels = {
  admin: AdminProfile,
  creator: CreatorProfile,
  fan: FanProfile,
};
const effectiveProfileRole = (user) => user?.role === "admin" ? "admin" : user?.creatorApprovalStatus === "approved" || ["creator", "business"].includes(user?.profileType) ? "creator" : "fan";

function stripUndefined(value) {
  return Object.entries(value).reduce((result, [key, entry]) => {
    if (entry !== undefined) {
      result[key] = entry;
    }

    return result;
  }, {});
}

function normalizeNotificationPreferences(role, preferences = {}) {
  const inAppDefault = preferences.inApp ?? true;
  if (role === "admin") {
    return {
      email: preferences.email ?? true,
      inApp: inAppDefault,
      comments: preferences.comments ?? inAppDefault,
      reactions: preferences.reactions ?? inAppDefault,
      security: true,
    };
  }

  return {
    email: preferences.email ?? true,
    inApp: inAppDefault,
    comments: preferences.comments ?? inAppDefault,
    reactions: preferences.reactions ?? inAppDefault,
    followers: preferences.followers ?? inAppDefault,
    saves: preferences.saves ?? inAppDefault,
    reposts: preferences.reposts ?? inAppDefault,
    marketing: preferences.marketing ?? false,
    messages: preferences.messages ?? true,
    directAccess: preferences.directAccess ?? true,
    gifts: preferences.gifts ?? true,
  };
}

function accountDetails(user) {
  return {
    id: user._id,
    displayName: user.name,
    firstName: user.firstName || user.name?.trim().split(/\s+/)[0] || "",
    lastName: user.lastName || user.name?.trim().split(/\s+/).slice(1).join(" ") || "",
    username: user.username,
    email: user.email || "",
    phone: user.phone || "",
    role: user.role,
    profileType: user.profileType || "personal",
    businessContactButtons: user.businessContactButtons || [],
    businessContactButtonsConfigured: Boolean(user.businessContactButtonsConfigured),
    profilePhoto: user.avatar,
    isVerified: user.isVerified,
    status: user.status,
    activeStatus: serializeProfileStatus(user.activeStatus),
    activity_status: user.activity_status !== false,
    read_receipts: user.read_receipts !== false,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

async function ensureRoleProfile(user) {
  const Model = profileModels[effectiveProfileRole(user)];

  if (!Model) {
    throw new ApiError(400, "Unsupported user role");
  }

  return Model.findOneAndUpdate(
    { user: user._id },
    { $setOnInsert: { user: user._id } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
}

function serializeOwnProfile(user, profile) {
  const serialized = {
    account: accountDetails(user),
    profile: {
      id: profile._id,
      role: effectiveProfileRole(user),
      profileType: user.profileType || "personal",
      displayName: user.name,
      username: user.username,
      profilePhoto: user.avatar,
      coverPhoto: profile.coverPhoto,
      preferredLanguage: profile.preferredLanguage,
      timezone: profile.timezone,
      notificationPreferences: profile.notificationPreferences,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt,
    },
  };

  if (effectiveProfileRole(user) === "creator") {
    serialized.profile = {
      ...serialized.profile,
      bio: profile.bio,
      categories: profile.categories?.length ? profile.categories : profile.category ? [profile.category] : [],
      profileCategory: profile.profileCategory || "Digital creator",
      city: profile.city,
      country: profile.country,
      phoneNumber: profile.phoneNumber || user.phone || "",
      whatsapp: profile.whatsapp || "",
      socialLinks: profile.socialLinks || [],
      subscriptionPriceCents: profile.subscriptionPriceCents,
      nsfwEnabled: profile.nsfwEnabled,
      freePreviewEnabled: profile.freePreviewEnabled,
      messagingEnabled: profile.messagingEnabled,
      directAccessEnabled: profile.directAccessEnabled,
      directAccessPriceStars: profile.directAccessPriceStars,
      directCallEnabled: profile.directCallEnabled,
      directCallPriceStars: profile.directCallPriceStars,
      directCallDurationMinutes: profile.directCallDurationMinutes,
      ppmEnabled: profile.ppmEnabled,
      ppmPrice: profile.ppmPrice,
      profileVisibility: profile.profileVisibility,
      verificationStatus: user.isVerified ? "verified" : profile.verificationStatus,
    };
  }

  if (user.role === "fan") {
    serialized.profile = {
      ...serialized.profile,
      bio: profile.bio,
      city: profile.city,
      country: profile.country,
      phoneNumber: profile.phoneNumber || user.phone || "",
      whatsapp: profile.whatsapp || "",
      profileVisibility: profile.profileVisibility,
    };
  }

  if (user.role === "admin") {
    serialized.profile = {
      ...serialized.profile,
      phoneNumber: profile.phoneNumber,
      lastLoginAt: profile.lastLoginAt,
    };
  }

  serialized.completion = calculateCompletion(user, profile);
  return serialized;
}

function serializeBlockedAccount(block) {
  const blocked = block.blocked;

  return {
    id: blocked._id,
    blockId: block._id,
    displayName: blocked.name,
    username: blocked.username,
    role: blocked.role,
    profilePhoto: blocked.avatar,
    isVerified: blocked.isVerified,
    blockedAt: block.createdAt,
  };
}

function serializeMutedAccount(preference) {
  const creator = preference.creator;

  return {
    id: creator._id,
    mutedPreferenceId: preference._id,
    displayName: creator.name,
    username: creator.username,
    role: creator.role,
    profilePhoto: creator.avatar,
    isVerified: creator.isVerified,
    mutedAt: preference.createdAt,
  };
}

function serializeHiddenSeen(preference) {
  const publication = preference.publication;
  const creator = publication.creator;

  return {
    id: publication._id,
    hiddenPreferenceId: preference._id,
    title: publication.title || "Untitled Seen",
    summary: publication.summary || "",
    coverMedia: publication.coverMedia || null,
    creator: creator ? {
      id: creator._id,
      displayName: creator.name,
      username: creator.username,
      role: creator.role,
      profilePhoto: creator.avatar,
      isVerified: creator.isVerified,
    } : null,
    hiddenAt: preference.createdAt,
    reason: preference.reason || "",
  };
}

function calculateCompletion(user, profile) {
  if (effectiveProfileRole(user) === "creator") {
    const categories = profile.categories?.length ? profile.categories : profile.category ? [profile.category] : [];
    const checks = [
      Boolean(user.name),
      Boolean(user.username),
      Boolean(user.avatar),
      Boolean(profile.bio),
      categories.length > 0,
      Number(profile.subscriptionPriceCents) >= 300,
      user.isVerified || profile.verificationStatus !== "not_submitted",
    ];

    return {
      percentage: Math.round((checks.filter(Boolean).length / checks.length) * 100),
      completed: checks.filter(Boolean).length,
      total: checks.length,
    };
  }

  if (user.role === "fan") {
    const checks = [Boolean(user.name), Boolean(user.username), Boolean(user.avatar)];

    return {
      percentage: Math.round((checks.filter(Boolean).length / checks.length) * 100),
      completed: checks.filter(Boolean).length,
      total: checks.length,
    };
  }

  return { percentage: 100, completed: 1, total: 1 };
}

export const getMyProfile = asyncHandler(async (req, res) => {
  const profile = await ensureRoleProfile(req.user);

  return sendResponse(res, 200, "Profile fetched", serializeOwnProfile(req.user, profile));
});

export const getMyPrivacySettings = asyncHandler(async (req, res) => {
  const profile = await ensureRoleProfile(req.user);
  return sendResponse(res, 200, "Privacy settings fetched", {
    role: req.user.role,
    memberNumber: req.user.memberNumber,
    showMemberNumber: req.user.showMemberNumber !== false,
    profileVisibility: profile.profileVisibility || (effectiveProfileRole(req.user) === "creator" ? "public" : "private"),
    privacySettings: { ...(profile.privacySettings?.toObject?.() || profile.privacySettings || {}), activityStatus: req.user.activity_status !== false, readReceipts: req.user.read_receipts !== false },
  });
});

export const updateMyPrivacySettings = asyncHandler(async (req, res) => {
  const input = req.body.privacySettings || req.body;
  const preferences = {};
  for (const [key, camel] of [["activity_status", "activityStatus"], ["read_receipts", "readReceipts"]]) {
    const value = Object.hasOwn(req.body, key) ? req.body[key] : input[camel];
    if (value !== undefined) {
      if (typeof value !== "boolean") throw new ApiError(400, "Privacy switches must be true or false");
      preferences[key] = value;
    }
  }
  if (Object.keys(preferences).length) {
    await User.updateOne({ _id: req.user._id }, { $set: preferences });
    Object.assign(req.user, preferences);
    req.app.get("io")?.to(`user:${req.user._id}`).emit("privacy:updated", preferences);
    // A payload-free refresh removes cached ticks/presence without exposing who changed a preference.
    await notifyPrivacyRefresh(req.app.get("io"), req.user._id);
  }

  if (Object.hasOwn(req.body, "showMemberNumber")) {
    if (typeof req.body.showMemberNumber !== "boolean") throw new ApiError(400, "Show my number must be true or false");
    await User.updateOne({ _id: req.user._id }, { $set: { showMemberNumber: req.body.showMemberNumber } });
    const profile = await ensureRoleProfile(req.user);
    return sendResponse(res, 200, "Member number visibility updated", {
      role: req.user.role,
      memberNumber: req.user.memberNumber,
      showMemberNumber: req.body.showMemberNumber,
      profileVisibility: profile.profileVisibility,
      privacySettings: { ...(profile.privacySettings?.toObject?.() || profile.privacySettings || {}), activityStatus: req.user.activity_status !== false, readReceipts: req.user.read_receipts !== false },
    });
  }
  const profileRole = effectiveProfileRole(req.user);
  const updates = stripUndefined(validateSettingsPayload(profileRole, "privacy", req.body));
  const Model = profileModels[profileRole];
  // Patch individual preferences so other privacy choices are never replaced.
  if (updates.privacySettings) {
    for (const [key, value] of Object.entries(updates.privacySettings)) updates[`privacySettings.${key}`] = value;
    delete updates.privacySettings;
  }
  await Model.updateOne(
    { user: req.user._id },
    { $set: updates, $setOnInsert: { user: req.user._id } },
    { upsert: true, runValidators: true }
  );
  const profile = await ensureRoleProfile(req.user);
  return sendResponse(res, 200, "Privacy settings updated", {
    role: req.user.role,
    memberNumber: req.user.memberNumber,
    showMemberNumber: req.user.showMemberNumber !== false,
    profileVisibility: profile.profileVisibility || (effectiveProfileRole(req.user) === "creator" ? "public" : "private"),
    privacySettings: { ...(profile.privacySettings?.toObject?.() || profile.privacySettings || {}), activityStatus: req.user.activity_status !== false, readReceipts: req.user.read_receipts !== false },
  });
});

export const listMyBlockedAccounts = asyncHandler(async (req, res) => {
  const blocks = await UserBlock.find({ blocker: req.user._id })
    .sort({ createdAt: -1 })
    .populate("blocked", "name username role avatar isVerified status")
    .lean();

  return sendResponse(res, 200, "Blocked accounts fetched", {
    items: blocks.filter((block) => block.blocked).map(serializeBlockedAccount),
  });
});

export const unblockAccount = asyncHandler(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
    throw new ApiError(400, "Invalid account");
  }

  const result = await UserBlock.deleteOne({ blocker: req.user._id, blocked: req.params.userId });

  return sendResponse(res, 200, result.deletedCount ? "Account unblocked" : "Account was not blocked", {
    blockedUserId: req.params.userId,
    unblocked: true,
  });
});

export const listMyMutedAccounts = asyncHandler(async (req, res) => {
  const preferences = await PublicationPreference.find({ user: req.user._id, type: { $in: ["MUTED_CREATOR", "HIDDEN_STORY_CREATOR"] } })
    .sort({ createdAt: -1 })
    .populate("creator", "name username role avatar isVerified status")
    .lean();

  const [conversations, groups] = await Promise.all([
    Conversation.find({ mutedBy: req.user._id, $or: [{ participants: req.user._id }, { fan: req.user._id }, { creator: req.user._id }] }).populate("participants fan creator", "name username avatar role isVerified").lean(),
    GroupConversation.find({ mutedBy: req.user._id, members: req.user._id, deletedAt: null }).select("name avatar updatedAt").lean(),
  ]);
  const accounts = new Map();
  const add = (account, muteType) => {
    const key = String(account.id);
    const existing = accounts.get(key);
    if (existing) existing.muteTypes = [...new Set([...existing.muteTypes, muteType])];
    else accounts.set(key, { ...account, muteTypes: [muteType] });
  };
  for (const preference of preferences) {
    if (preference.creator) add(serializeMutedAccount(preference), preference.type === "HIDDEN_STORY_CREATOR" ? "stories" : "posts");
  }
  for (const conversation of conversations) {
    const other = [...(conversation.participants || []), conversation.fan, conversation.creator].find(person => person?._id && String(person._id) !== String(req.user._id));
    if (other) add({ id: other._id, displayName: other.name, username: other.username, profilePhoto: other.avatar, isVerified: other.isVerified }, "messages");
  }
  for (const group of groups) add({ id: group._id, displayName: group.name, profilePhoto: group.avatar, kind: "group" }, "group");
  return sendResponse(res, 200, "Muted accounts fetched", { items: [...accounts.values()] });
});

export const unmuteAccount = asyncHandler(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
    throw new ApiError(400, "Invalid account");
  }

  const result = await PublicationPreference.deleteMany({
    creator: req.params.userId,
    type: { $in: ["MUTED_CREATOR", "HIDDEN_STORY_CREATOR"] },
    user: req.user._id,
  });

  await Promise.all([
    Conversation.updateMany({ mutedBy: req.user._id, $or: [{ participants: { $all: [req.user._id, req.params.userId] } }, { fan: req.user._id, creator: req.params.userId }, { fan: req.params.userId, creator: req.user._id }] }, { $pull: { mutedBy: req.user._id } }),
    GroupConversation.updateOne({ _id: req.params.userId, members: req.user._id, deletedAt: null }, { $pull: { mutedBy: req.user._id } }),
  ]);
  return sendResponse(res, 200, result.deletedCount ? "Account unmuted" : "Account was not muted", {
    mutedUserId: req.params.userId,
    unmuted: true,
  });
});

export const listMyHiddenSeens = asyncHandler(async (req, res) => {
  const preferences = await PublicationPreference.find({ user: req.user._id, type: "HIDDEN_SEEN" })
    .sort({ createdAt: -1 })
    .populate({
      path: "publication",
      select: "title summary coverMedia creator kind status publishedAt",
      populate: { path: "creator", select: "name username role avatar isVerified status" },
    })
    .lean();

  return sendResponse(res, 200, "Hidden Seens fetched", {
    items: preferences
      .filter((preference) => preference.publication?.kind === "SEEN")
      .map(serializeHiddenSeen),
  });
});

export const showHiddenSeenAgain = asyncHandler(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.seenId)) {
    throw new ApiError(400, "Invalid Seen");
  }

  const result = await PublicationPreference.deleteOne({
    publication: req.params.seenId,
    type: "HIDDEN_SEEN",
    user: req.user._id,
  });

  return sendResponse(res, 200, result.deletedCount ? "Seen will be shown again" : "Seen was not hidden", {
    publicationId: req.params.seenId,
    hidden: false,
  });
});

export const getMyNotificationSettings = asyncHandler(async (req, res) => {
  const profile = await ensureRoleProfile(req.user);
  const role = effectiveProfileRole(req.user);
  return sendResponse(res, 200, "Notification settings fetched", {
    role,
    notificationPreferences: normalizeNotificationPreferences(role, profile.notificationPreferences || {}),
  });
});

export const updateMyNotificationSettings = asyncHandler(async (req, res) => {
  const role = effectiveProfileRole(req.user);
  const updates = stripUndefined(validateSettingsPayload(role, "notifications", req.body));
  const Model = profileModels[role];
  await Model.updateOne(
    { user: req.user._id },
    { $set: updates, $setOnInsert: { user: req.user._id } },
    { upsert: true, runValidators: true }
  );
  const profile = await ensureRoleProfile(req.user);
  req.app.get("io")?.to(`user:${req.user._id}`).emit("activity:updated", { preferencesChanged: true });
  return sendResponse(res, 200, "Notification settings updated", {
    role,
    notificationPreferences: normalizeNotificationPreferences(role, profile.notificationPreferences || {}),
  });
});

export const getMyGiftSettings = asyncHandler(async (req, res) => {
  const [activeCategoryIds, preference] = await Promise.all([
    GiftCategory.find({ isActive: true }).distinct("_id"),
    GiftPreference.findOne({ user: req.user._id }).select("enabledGifts").lean(),
  ]);
  const gifts = await Gift.find({ isActive: true, category: { $in: activeCategoryIds } })
    .populate({ path: "category", match: { isActive: true } })
    .sort({ sortOrder: 1, createdAt: 1 })
    .lean();
  gifts.sort((left, right) => Number(left.category?.sortOrder || 100000) - Number(right.category?.sortOrder || 100000) || Number(left.sortOrder || 0) - Number(right.sortOrder || 0));
  const enabled = preference ? new Set(preference.enabledGifts.map(String)) : null;
  return sendResponse(res, 200, "Gift settings fetched", { gifts: gifts.map((gift) => ({ ...serializeGift(gift), enabled: enabled ? enabled.has(String(gift._id)) : true })) });
});

export const updateMyGiftSettings = asyncHandler(async (req, res) => {
  if (!Array.isArray(req.body.enabledGiftIds) || req.body.enabledGiftIds.length > 500) throw new ApiError(400, "A valid gift selection is required");
  const ids = [...new Set(req.body.enabledGiftIds.map(String))];
  if (ids.some((id) => !mongoose.isValidObjectId(id))) throw new ApiError(400, "Gift selection contains an invalid id");
  const activeIds = await Gift.distinct("_id", { _id: { $in: ids }, isActive: true });
  if (activeIds.length !== ids.length) throw new ApiError(400, "Gift selection contains an unavailable gift");
  await GiftPreference.findOneAndUpdate({ user: req.user._id }, { $set: { enabledGifts: activeIds } }, { upsert: true, new: true, runValidators: true });
  const activeCategoryIds = await GiftCategory.find({ isActive: true }).distinct("_id");
  const gifts = await Gift.find({ isActive: true, category: { $in: activeCategoryIds } })
    .populate({ path: "category", match: { isActive: true } })
    .sort({ sortOrder: 1, createdAt: 1 })
    .lean();
  gifts.sort((left, right) => Number(left.category?.sortOrder || 100000) - Number(right.category?.sortOrder || 100000) || Number(left.sortOrder || 0) - Number(right.sortOrder || 0));
  const enabled = new Set(activeIds.map(String));
  return sendResponse(res, 200, "Gift settings updated", { gifts: gifts.map((gift) => ({ ...serializeGift(gift), enabled: enabled.has(String(gift._id)) })) });
});

export const getMyInvitations = asyncHandler(async (req, res) => {
  const [rows, joins] = await Promise.all([
    Referral.find({ inviter: req.user._id }).sort({ attributedAt: -1 }).populate({ path: "invitee", match: { status: "active" }, select: "name username avatar creatorApprovalStatus role" }).lean(),
    InvitationFan.find({ inviter: req.user._id }).sort({ createdAt: -1 }).populate({ path: "fan", match: { status: "active" }, select: "name username avatar" }).lean(),
  ]);
  const uniquePeople = new Map();
  const addPerson = (person, type, joinedAt) => {
    if (!person) return;
    const id = String(person._id);
    const existing = uniquePeople.get(id);
    if (existing && new Date(existing.joinedAt) <= new Date(joinedAt)) return;
    uniquePeople.set(id, { id, name: person.name, username: person.username, avatar: person.avatar || "", type, joinedAt });
  };
  rows.forEach(row => addPerson(row.invitee, row.type, row.attributedAt));
  joins.forEach(row => addPerson(row.fan, row.type || "friend", row.createdAt));
  const people = [...uniquePeople.values()].sort((a, b) => new Date(b.joinedAt) - new Date(a.joinedAt));
  const friends = people.filter(person => person.type === "friend"), creators = people.filter(person => person.type === "creator");
  const ringEarned = Boolean(req.user.friendInviteRingEarnedAt || friends.length >= 3);
  if (ringEarned && !req.user.friendInviteRingEarnedAt) await User.updateOne({ _id: req.user._id, friendInviteRingEarnedAt: null }, { $set: { friendInviteRingEarnedAt: new Date() } });
  return sendResponse(res, 200, "Invitations fetched", { code: referralCodes(req.user).friend, joinedCount: friends.length, friends, creators, ringEarned });
});

export const muteAccount = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.userId) || String(req.params.userId) === String(req.user._id)) throw new ApiError(400, "Invalid account");
  const person = await User.exists({ _id: req.params.userId, status: "active" });
  if (!person) throw new ApiError(404, "Account not found");
  await PublicationPreference.updateOne({ user: req.user._id, creator: req.params.userId, type: "MUTED_CREATOR" }, { $setOnInsert: { user: req.user._id, creator: req.params.userId, type: "MUTED_CREATOR" } }, { upsert: true });
  return sendResponse(res, 200, "Account muted", { mutedUserId: req.params.userId });
});

export const getMyAccountSettings = asyncHandler(async (req, res) => {
  const profile = await ensureRoleProfile(req.user);
  return sendResponse(res, 200, "Account settings fetched", {
    account: { ...accountDetails(req.user), profileAccountType: profileAccountType(req.user), profileCategory: profileCategory(req.user, profile) },
    preferences: {
      preferredLanguage: profile.preferredLanguage,
      preferredLanguageExplicit: Boolean(profile.uiLanguageSelectedAt),
      timezone: profile.timezone,
      phoneNumber: profile.phoneNumber || req.user.phone || "",
    },
  });
});

export const updateMyAccountSettings = asyncHandler(async (req, res) => {
  if (Object.hasOwn(req.body, "profileAccountType")) {
    if (String(req.body.profileAccountType).toLowerCase() === "business") await requireCountryFeature(req.user._id, "businessAccounts");
    const updates = validateProfileAccountType(req.user, req.body);
    const user = await User.findByIdAndUpdate(req.user._id, { $set: updates }, { new: true, runValidators: true });
    const profile = await ensureRoleProfile(user);
    return sendResponse(res, 200, "Account type updated", {
      account: { ...accountDetails(user), profileAccountType: profileAccountType(user), profileCategory: profileCategory(user, profile) },
    });
  }
  const updates = stripUndefined(validateSettingsPayload(req.user.role, "account", req.body));
  if (updates.phoneNumber !== undefined) {
    const phone = normalizePhone(updates.phoneNumber);
    if (phone && await User.exists({ phone, _id: { $ne: req.user._id } })) throw new ApiError(409, "That phone number is already in use");
    updates.phoneNumber = phone;
    await User.updateOne({ _id: req.user._id }, phone ? { $set: { phone } } : { $unset: { phone: 1 } });
  }
  if (updates.preferredLanguage !== undefined) updates.uiLanguageSelectedAt = new Date();
  const Model = profileModels[effectiveProfileRole(req.user)];
  await Model.updateOne(
    { user: req.user._id },
    { $set: updates, $setOnInsert: { user: req.user._id } },
    { upsert: true, runValidators: true }
  );
  const profile = await ensureRoleProfile(req.user);
  return sendResponse(res, 200, "Account settings updated", {
    account: accountDetails(req.user),
    preferences: {
      preferredLanguage: profile.preferredLanguage,
      preferredLanguageExplicit: Boolean(profile.uiLanguageSelectedAt),
      timezone: profile.timezone,
      phoneNumber: profile.phoneNumber || req.user.phone || "",
    },
  });
});

export const updateMyProfile = asyncHandler(async (req, res) => {
  const { common, profile } = validateRoleProfilePayload(effectiveProfileRole(req.user), req.body, req.user);
  const commonUpdates = stripUndefined(common);
  const profileUpdates = stripUndefined(profile);

  if (profileUpdates.phoneNumber !== undefined) {
    const phone = normalizePhone(profileUpdates.phoneNumber);
    if (phone && await User.exists({ phone, _id: { $ne: req.user._id } })) throw new ApiError(409, "That phone number is already in use");
    profileUpdates.phoneNumber = phone;
    if (phone) commonUpdates.phone = phone;
    else await User.updateOne({ _id: req.user._id }, { $unset: { phone: 1 } });
  }

  if (commonUpdates.username && commonUpdates.username !== req.user.username) {
    if (req.user.usernameLocked) throw new ApiError(423, "Your username is locked. Contact support if you believe this is a mistake", "USERNAME_LOCKED");
    const changedAt = req.user.usernameChangedAt ? new Date(req.user.usernameChangedAt) : null;
    const nextAllowedAt = changedAt ? new Date(changedAt.getTime() + 14 * 24 * 60 * 60 * 1000) : null;
    if (!req.user.usernameChangeRequired && nextAllowedAt && nextAllowedAt > new Date()) {
      throw new ApiError(429, `You can change your username again after ${nextAllowedAt.toISOString()}`, "USERNAME_CHANGE_COOLDOWN");
    }
    await requireUsernameAvailable(commonUpdates.username, { userId: req.user._id });
    const oldUsername = req.user.username;
    commonUpdates.usernameChangedAt = new Date();
    commonUpdates.usernameChangeRequired = false;
    await UsernameReservation.findOneAndUpdate(
      { username: oldUsername },
      { $set: { user: req.user._id, expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000) } },
      { upsert: true, setDefaultsOnInsert: true }
    );
    await protectVerifiedHandle(req.user, oldUsername);
  }
  if (commonUpdates.email && commonUpdates.email !== req.user.email) {
    const emailTaken = await User.exists({ email: commonUpdates.email, _id: { $ne: req.user._id } });
    if (emailTaken) throw new ApiError(409, "That email address is already in use");
  }

  if (Object.keys(commonUpdates).length) {
    try {
      await User.updateOne({ _id: req.user._id }, { $set: commonUpdates }, { runValidators: true });
    } catch (error) {
      if (error?.code === 11000) {
        if (error?.keyPattern?.email || error?.keyValue?.email) throw new ApiError(409, "That email address is already in use");
        throw new ApiError(409, "That username is already taken");
      }
      throw error;
    }
  }

  if (Object.keys(profileUpdates).length) {
    const Model = profileModels[effectiveProfileRole(req.user)];

    await Model.updateOne(
      { user: req.user._id },
      { $set: profileUpdates, $setOnInsert: { user: req.user._id } },
      { upsert: true, runValidators: true }
    );
  }

  const user = await User.findById(req.user._id);
  const updatedProfile = await ensureRoleProfile(user);
  if (typeof req.body.bio === "string" && req.body.bio.trim()) void screenOffPlatform({ user: req.user, text: req.body.bio, scope: "PROFILE", surface: "profile bio" }); // B1

  return sendResponse(res, 200, "Profile updated", serializeOwnProfile(user, updatedProfile));
});

export const changeMyPassword = asyncHandler(async (req, res) => {
  const currentPassword = String(req.body.currentPassword || "");
  const newPassword = String(req.body.newPassword || "");

  if (!currentPassword || !newPassword) {
    throw new ApiError(400, "Current password and new password are required");
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    throw new ApiError(400, "New password must be between 8 and 128 characters");
  }
  if (currentPassword === newPassword) {
    throw new ApiError(400, "New password must be different from the current password");
  }

  const user = await User.findById(req.user._id).select("+password");
  if (!user || !(await user.comparePassword(currentPassword))) {
    throw new ApiError(400, "Current password is incorrect");
  }

  user.password = newPassword;
  await user.save();
  return sendResponse(res, 200, "Password changed successfully");
});

export const uploadMyAvatar = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new ApiError(400, "Profile photo is required");
  }

  const storedFile = await storeFile(req.file);
  const oldAvatar = req.user.avatar;

  req.user.avatar = storedFile.url;
  await req.user.save();

  if (oldAvatar && oldAvatar !== storedFile.url) {
    await deleteStoredFile(oldAvatar);
  }

  const profile = await ensureRoleProfile(req.user);

  return sendResponse(res, 200, "Profile photo updated", serializeOwnProfile(req.user, profile));
});

export const removeMyAvatar = asyncHandler(async (req, res) => {
  const oldAvatar = req.user.avatar;

  req.user.avatar = "";
  await req.user.save();

  if (oldAvatar) {
    await deleteStoredFile(oldAvatar);
  }

  const profile = await ensureRoleProfile(req.user);

  return sendResponse(res, 200, "Profile photo removed", serializeOwnProfile(req.user, profile));
});

export const uploadMyCover = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new ApiError(400, "Cover photo is required");
  }

  const profile = await ensureRoleProfile(req.user);
  const oldCover = profile.coverPhoto;
  const storedFile = await storeFile(req.file);

  profile.coverPhoto = storedFile.url;
  await profile.save();

  if (oldCover && oldCover !== storedFile.url) {
    await deleteStoredFile(oldCover);
  }

  return sendResponse(res, 200, "Cover photo updated", serializeOwnProfile(req.user, profile));
});

export const removeMyCover = asyncHandler(async (req, res) => {
  const profile = await ensureRoleProfile(req.user);
  const oldCover = profile.coverPhoto;

  profile.coverPhoto = "";
  await profile.save();

  if (oldCover) {
    await deleteStoredFile(oldCover);
  }

  return sendResponse(res, 200, "Cover photo removed", serializeOwnProfile(req.user, profile));
});

export const checkUsernameAvailability = asyncHandler(async (req, res) => {
  const username = validateUsername(req.query.username);
  const currentUserId = req.user?._id ?? new mongoose.Types.ObjectId();
  const conflict = await usernameConflict(username, { userId: currentUserId });

  return sendResponse(res, 200, "Username availability checked", {
    username,
    available: !conflict,
  });
});

export const getMyProfileCompletion = asyncHandler(async (req, res) => {
  const profile = await ensureRoleProfile(req.user);

  return sendResponse(res, 200, "Profile completion fetched", calculateCompletion(req.user, profile));
});

export const getPublicCreatorProfile = asyncHandler(async (req, res) => {
  const username = normalizeUsername(req.params.username);
  const user = await User.findOne({
    username,
    role: { $in: ["fan", "creator"] },
    creatorApprovalStatus: "approved",
    status: "active",
  });

  if (!user) {
    throw new ApiError(404, "Creator profile not found");
  }

  const profile = await ensureRoleProfile(user);

  if (profile.profileVisibility !== "public") {
    throw new ApiError(404, "Creator profile not found");
  }

  const posts = await Content.find({ creator: user._id, status: { $in: ["PUBLISHED", "published"] } })
    .sort({ publishedAt: -1 }).limit(20).populate("creator", "name username avatar").lean();
  return sendResponse(res, 200, "Creator profile fetched", {
    creator: {
      displayName: user.name,
      username: user.username,
      profilePhoto: user.avatar,
      coverPhoto: profile.coverPhoto,
      isVerified: user.isVerified,
      bio: profile.bio,
      categories: profile.categories?.length ? profile.categories : profile.category ? [profile.category] : [],
      city: profile.city,
      country: profile.country,
      socialLinks: profile.socialLinks || [],
      subscriptionPriceCents: profile.subscriptionPriceCents,
      freePreviewEnabled: profile.freePreviewEnabled,
      messagingEnabled: profile.messagingEnabled,
      joinedAt: user.createdAt,
    },
    posts: posts.map((post) => serializeContent(post, null)),
  });
});

export const getPublicFanProfile = asyncHandler(async (req, res) => {
  const username = normalizeUsername(req.params.username);
  const user = await User.findOne({ username, role: "fan", status: "active" });

  if (!user) {
    throw new ApiError(404, "Fan profile not found");
  }

  const profile = await ensureRoleProfile(user);

  if (profile.profileVisibility !== "public") {
    throw new ApiError(404, "Fan profile not found");
  }

  return sendResponse(res, 200, "Fan profile fetched", {
    fan: {
      displayName: user.name,
      username: user.username,
      profilePhoto: user.avatar,
      bio: profile.bio,
      joinedAt: user.createdAt,
    },
  });
});
