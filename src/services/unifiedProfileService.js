import { wallClosedReason, wallExpiresAt, wallLifecycleStatus } from "./wallLifecycleService.js";
import { serializeContent } from "./contentAccessService.js";
import { serializePublication } from "./publicationAccessService.js";
import { serializeProfileStatus } from "./statusService.js";
import { profileAccountType, profileCategory } from "../constants/profileCategoryConstants.js";
import { callsAllowedWithPolicy } from "./callAvailabilityService.js";
import { canViewProfileSaved } from "./profileSavedVisibility.js";

const safeHttpUrl = (value) => {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
};

export function profileViewerCapabilities(owner, viewer, roleProfile = null) {
  const isOwner = Boolean(viewer?._id && String(viewer._id) === String(owner._id));
  const consumerOwner = ["fan", "creator"].includes(owner.role);
  const consumerViewer = ["fan", "creator"].includes(viewer?.role);
  const approved = consumerOwner && (owner.creatorApprovalStatus === "approved" || ["creator", "business"].includes(owner.profileType));
  return {
    isOwner,
    canEditProfile: isOwner,
    // Every signed-in consumer can publish free Seens, stories, and Wall posts.
    // Creator approval only gates monetization/Studio features.
    canCreate: isOwner && consumerOwner,
    canAccessStudio: approved,
    canAccessVerification: isOwner && consumerOwner,
    canAccessSettings: isOwner,
    canViewDrafts: approved,
    canMessage: Boolean(viewer?._id && !isOwner && consumerViewer && consumerOwner && (!approved || roleProfile?.messagingEnabled !== false)),
    canFollow: Boolean(viewer?._id && !isOwner && consumerViewer && consumerOwner),
    canSeePrivateAccountSummary: isOwner,
  };
}

function completion(owner, roleProfile) {
  const checks = owner.creatorApprovalStatus === "approved"
    ? [owner.name, owner.username, owner.avatar, roleProfile?.bio, roleProfile?.categories?.length || roleProfile?.category, owner.isVerified || roleProfile?.verificationStatus !== "not_submitted"]
    : [owner.name, owner.username, owner.avatar, roleProfile?.bio];
  const completed = checks.filter(Boolean).length;
  return { completed, total: checks.length, percentage: Math.round((completed / checks.length) * 100) };
}

export function serializeUnifiedProfile({ blockedCallCountries, activeStoryCount = 0, content = [], entitledExperienceIds = new Set(), entitledSeenIds = new Set(), experienceOwnerCounts = new Map(), experiences = [], followerCount = 0, followingCount = 0, seenByCount = 0, media = [], membershipIncludedExperienceIds = new Set(), owner, ownWallPosts = [], pinnedMessageGroup = null, planets = [], premiumMembershipPublicationId = null, viewerWorldMembership = null, profileStories = [], publishedContentCount = content.length, reposts = [], roleProfile, seenOwnerCounts = new Map(), seens = [], series = [], sharedSeens = [], sharedWallPosts = [], supporterCount = 0, typicalReplyHours = null, viewer, viewerRelationships = [], viewerSeeSignalSent = false, worldMemberCounts = new Map(), worldMemberPreviews = new Map(), worldOnlineMemberCounts = new Map(), worldMonthlyIncomeUsd = new Map() }) {
  const capabilities = profileViewerCapabilities(owner, viewer, roleProfile);
  capabilities.canViewSaved = canViewProfileSaved({ ownerId: owner._id, viewerId: viewer?._id, visibility: roleProfile?.privacySettings?.savedPlacesVisibility || "everyone", following: viewerRelationships.some(item => item.type === "FOLLOW") });
  const callsAvailable = callsAllowedWithPolicy([owner.monetization?.country, roleProfile?.country], blockedCallCountries);
  const creatorEnabled = owner.creatorApprovalStatus === "approved" || ["creator", "business"].includes(owner.profileType);
  const contentViewer = capabilities.isOwner ? viewer : null;
  const socialLinks = creatorEnabled
    ? (roleProfile?.socialLinks || []).map((item) => ({ platform: item.platform, url: safeHttpUrl(item.url) })).filter((item) => item.url)
    : [];
  const profile = {
    id: roleProfile?._id,
    ownerUserId: owner._id,
    role: owner.role,
    profileType: owner.profileType || (creatorEnabled ? "creator" : "personal"),
    isCreator: creatorEnabled,
    profileAccountType: profileAccountType(owner),
    profileCategory: profileCategory(owner, roleProfile || {}),
    displayName: owner.name,
    friendInviteRingEarned: Boolean(owner.friendInviteRingEarnedAt),
    username: owner.username,
    savedPlacesVisibility: roleProfile?.privacySettings?.savedPlacesVisibility || "everyone",
    savedPlacesVisibility: roleProfile?.privacySettings?.savedPlacesVisibility || "everyone",
    avatar: owner.avatar || "",
    cover: roleProfile?.coverPhoto || "",
    bio: roleProfile?.bio || "",
    categories: creatorEnabled ? (roleProfile?.categories?.length ? roleProfile.categories : roleProfile?.category ? [roleProfile.category] : []) : [],
    location: [roleProfile?.city, roleProfile?.country].filter(Boolean).join(", "),
    socialLinks,
    ...(profileAccountType(owner) === "business" ? {
      businessContact: {
        enabled: owner.businessContactButtonsConfigured ? (owner.businessContactButtons || []) : ["call", "directions", "website"],
        call: roleProfile?.phoneNumber || owner.businessContact?.call || "",
        directions: [roleProfile?.city, roleProfile?.country].filter(Boolean).join(", ") || owner.businessContact?.directions || "",
        website: socialLinks.find((item) => String(item.platform).toLowerCase() === "website")?.url || safeHttpUrl(owner.businessContact?.website) || "",
      },
    } : {}),
    joinedAt: owner.createdAt,
    city: roleProfile?.city || "",
    verified: Boolean(owner.isVerified),
    activeStatus: serializeProfileStatus(owner.activeStatus),
    activeStoryCount: Number(activeStoryCount) || 0,
    hasActiveStories: Number(activeStoryCount) > 0,
    ...(creatorEnabled ? {
      directAccess: {
        enabled: Boolean(roleProfile?.directAccessEnabled),
        priceStars: Number(roleProfile?.directAccessPriceStars || 100),
        durationHours: 48,
        messageLimit: 3,
        callEnabled: Boolean(callsAvailable && roleProfile?.directCallEnabled),
        callsAvailable,
        callsUnavailableReason: callsAvailable ? "" : "Calls are unavailable in your country",
        callPriceStars: Number(roleProfile?.directCallPriceStars || 500),
        callDurationMinutes: Number(roleProfile?.directCallDurationMinutes || 5),
        ...(Number(typicalReplyHours) > 0 ? { typicalReplyHours: Number(typicalReplyHours) } : {}),
      },
    } : {}),
    pinnedMessageGroup: pinnedMessageGroup ? { id: String(pinnedMessageGroup._id), name: pinnedMessageGroup.name, avatarUrl: pinnedMessageGroup.avatar || null, memberCount: pinnedMessageGroup.members?.length || 0 } : null,
  };

  if (capabilities.isOwner) {
    profile.email = owner.email || "";
    profile.memberNumber = owner.memberNumber;
    profile.showMemberNumber = owner.showMemberNumber !== false;
    profile.creatorApprovalStatus = owner.creatorApprovalStatus;
    profile.creatorApplicationStatus = roleProfile?.verificationStatus || "not_submitted";
  }

  return {
    profile,
    publicMetrics: { publishedContentCount, followerCount, followingCount, seenByCount, supporterCount },
    publicContent: content.map((item) => serializeContent(item, contentViewer)),
    media: media.slice(0, 12),
    profileStories,
    series,
    seens: seens.map((item) => { const included = Boolean(item.includedInWorld || item.publishedSnapshot?.metadata?.includedInWorld || membershipIncludedExperienceIds.has(String(item._id))); const publication = serializePublication(item, contentViewer, { audienceAllowed: true, entitlement: entitledSeenIds.has(String(item._id)) ? "ENTITLED_SEEN" : premiumMembershipPublicationId && included ? "ACTIVE_PREMIUM_MEMBER" : null }); return publication ? { ...publication, engagement: item.engagement || {}, ownerCount: seenOwnerCounts.get(String(item._id)) || 0 } : null; }).filter(Boolean),
    sharedSeens: sharedSeens.map((item) => { const publication = serializePublication(item, contentViewer, { audienceAllowed: true }); return publication ? { ...publication, engagement: item.engagement || {}, shareId: item.shareId || null, shareCaption: item.shareCaption || "", feedCreatedAt: item.feedCreatedAt || item.createdAt, sharedBy: item.sharedBy || null } : null; }).filter(Boolean),
    sharedWallPosts: sharedWallPosts
      .map((item) => item.author ? item : ({ id: `share-${item.shareId}`, originalPostId: item._id, closedReason: wallClosedReason(item), isClosed: Boolean(wallClosedReason(item)), expiresAt: wallExpiresAt(item), lifecycleStatus: wallLifecycleStatus(item), shareId: item.shareId, text: item.text, shareCaption: item.shareCaption || "", context: item.context, location: item.location, media: item.media || [], createdAt: item.createdAt, feedCreatedAt: item.feedCreatedAt, sharedBy: { id: owner._id, name: owner.name, username: owner.username, avatar: owner.avatar || "", verified: Boolean(owner.isVerified) }, reactionCount: item.engagement?.reactionCount || 0, reactionBreakdown: item.engagement?.reactionBreakdown || {}, topReactions: item.engagement?.topReactions || [], viewerReaction: item.engagement?.viewerReaction || null, commentCount: item.engagement?.commentCount || 0, shareCount: item.engagement?.shareCount || 0, saveCount: item.engagement?.saveCount || 0, viewerShared: Boolean(item.engagement?.viewerShared), viewerSaved: Boolean(item.engagement?.viewerSaved), creator: { name: item.creator?.name, username: item.creator?.username, avatar: item.creator?.avatar || "", verified: Boolean(item.creator?.isVerified) } }))
      .sort((left, right) => new Date(right.feedCreatedAt || right.createdAt) - new Date(left.feedCreatedAt || left.createdAt)),
    reposts,
    wallPosts: ownWallPosts,
    planets: planets.map((item) => {
      const publication = serializePublication(item, contentViewer, { entitlement: premiumMembershipPublicationId && String(item._id) === String(premiumMembershipPublicationId) ? "ACTIVE_PREMIUM_MEMBER" : null });
      return publication ? { ...publication, viewer: { isOwner: capabilities.isOwner, isMember: Boolean(premiumMembershipPublicationId && String(item._id) === String(premiumMembershipPublicationId)), memberNumber: viewerWorldMembership && String(item._id) === String(viewerWorldMembership.premiumPublication) ? viewerWorldMembership.memberNumber : null, currentPeriodEnd: viewerWorldMembership && String(item._id) === String(viewerWorldMembership.premiumPublication) ? viewerWorldMembership.currentPeriodEnd : null }, ...(capabilities.isOwner ? { monthlyIncomeUsd: worldMonthlyIncomeUsd.get(String(item._id)) || 0 } : {}), memberCount: worldMemberCounts.get(String(item._id)) || 0, onlineMemberCount: worldOnlineMemberCounts.get(String(item._id)) || 0, memberPreview: worldMemberPreviews.get(String(item._id)) || [] } : null;
    }).filter(Boolean).slice(0, 3),
    experiences: experiences.map((item) => {
      const publication = serializePublication(item, contentViewer, {
        entitlement: entitledExperienceIds.has(String(item._id))
          ? "ENTITLED_EXPERIENCE"
          : membershipIncludedExperienceIds.has(String(item._id))
            ? "ACTIVE_PREMIUM_MEMBER"
            : null,
      });
      return publication ? { ...publication, ownerCount: experienceOwnerCounts.get(String(item._id)) || 0 } : null;
    }).filter(Boolean).slice(0, 3),
    viewerCapabilities: capabilities,
    viewerRelationship: { following: viewerRelationships.some((item) => item.type === "FOLLOW"), seeSignalSent: viewerSeeSignalSent || viewerRelationships.some((item) => item.type === "SEE_SIGNAL") },
    ...(capabilities.isOwner ? { profileCompletion: completion(owner, roleProfile) } : {}),
  };
}
