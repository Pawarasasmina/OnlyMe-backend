import assert from "node:assert/strict";
import test from "node:test";
import { profileViewerCapabilities, serializeUnifiedProfile } from "./unifiedProfileService.js";

const owner = { _id: "owner-id", role: "creator", name: "Creator", username: "creator", avatar: "", isVerified: false, creatorApprovalStatus: "approved", createdAt: new Date() };
const roleProfile = { _id: "profile-id", bio: "Bio", profileVisibility: "public", verificationStatus: "pending", socialLinks: [] };

test("public Saved tab follows the existing Edit Profile saved places visibility setting", () => {
  const input = { owner, roleProfile: { ...roleProfile, privacySettings: { savedPlacesVisibility: "only_me" } } };
  assert.equal(serializeUnifiedProfile({ ...input, viewer: owner }).viewerCapabilities.canViewSaved, true);
  assert.equal(serializeUnifiedProfile({ ...input, viewer: { _id: "visitor" } }).viewerCapabilities.canViewSaved, false);
  input.roleProfile.privacySettings.savedPlacesVisibility = "followers";
  assert.equal(serializeUnifiedProfile({ ...input, viewer: { _id: "visitor" } }).viewerCapabilities.canViewSaved, false);
  assert.equal(serializeUnifiedProfile({ ...input, viewer: { _id: "visitor" }, viewerRelationships: [{ type: "FOLLOW" }] }).viewerCapabilities.canViewSaved, true);
  input.roleProfile.privacySettings.savedPlacesVisibility = "everyone";
  assert.equal(serializeUnifiedProfile(input).viewerCapabilities.canViewSaved, true);
});

test("World monthly income is shown only to its owner", () => {
  const snapshot = { metadata: { title: "Morning Discipline", summary: "", category: "", tags: [], pricing: { mode: "MONTHLY", starsAmount: 490 }, planet: {} }, chapters: [], version: 1, frozenAt: new Date() };
  const world = { _id: "world-id", creator: owner._id, kind: "PREMIUM_WORLD", status: "PUBLISHED", publishedSnapshot: snapshot };
  const input = { owner, roleProfile, planets: [world], worldMemberCounts: new Map([["world-id", 12]]), worldMonthlyIncomeUsd: new Map([["world-id", 588]]) };
  const own = serializeUnifiedProfile({ ...input, viewer: owner });
  assert.equal(own.planets[0].monthlyIncomeUsd, 588);
  assert.equal(own.planets[0].memberCount, 12);
  const visitor = serializeUnifiedProfile({ ...input, viewer: { _id: "visitor", role: "fan" } });
  assert.equal(Object.hasOwn(visitor.planets[0], "monthlyIncomeUsd"), false);
  const empty = serializeUnifiedProfile({ ...input, viewer: owner, worldMonthlyIncomeUsd: new Map() });
  assert.equal(empty.planets[0].monthlyIncomeUsd, 0);
});

test("owner detection requires matching user IDs rather than usernames", () => {
  assert.equal(profileViewerCapabilities(owner, { _id: "other-id", username: "creator" }).isOwner, false);
  assert.equal(profileViewerCapabilities(owner, { _id: "owner-id" }).isOwner, true);
});

test("all account owners can create while creator approval gates Studio", () => {
  assert.equal(profileViewerCapabilities(owner, { _id: "owner-id" }).canCreate, true);
  const pending = profileViewerCapabilities({ ...owner, creatorApprovalStatus: "pending" }, { _id: "owner-id" });
  assert.equal(pending.canCreate, true);
  assert.equal(pending.canAccessStudio, false);
});

test("approved unified accounts receive creator capabilities while retaining the fan role", () => {
  const unifiedOwner = { ...owner, role: "fan", creatorApprovalStatus: "approved" };
  const capabilities = profileViewerCapabilities(unifiedOwner, { _id: "owner-id", role: "fan" });
  assert.equal(capabilities.canCreate, true);
  assert.equal(capabilities.canAccessStudio, true);
  assert.equal(capabilities.canAccessVerification, true);
});

test("creators can message eligible fan and creator profiles", () => {
  const creatorViewer = { _id: "viewer-creator", role: "creator" };
  assert.equal(profileViewerCapabilities(owner, creatorViewer, roleProfile).canMessage, true);
  assert.equal(profileViewerCapabilities({ ...owner, _id: "fan-owner", role: "fan" }, creatorViewer, {}).canMessage, true);
  assert.equal(profileViewerCapabilities(owner, creatorViewer, { ...roleProfile, messagingEnabled: false }).canMessage, false);
});

test("public profile contract excludes private account and verification fields", () => {
  const result = serializeUnifiedProfile({ owner: { ...owner, email: "private@example.com" }, roleProfile: { ...roleProfile, documentPath: "private/file", internalNote: "secret" }, viewer: null, content: [] });
  const json = JSON.stringify(result);
  assert.equal(result.viewerCapabilities.isOwner, false);
  assert.equal(json.includes("private@example.com"), false);
  assert.equal(json.includes("private/file"), false);
  assert.equal(json.includes("secret"), false);
  assert.equal("creatorVerificationStatus" in result.profile, false);
});

test("locked published content does not expose media URLs", () => {
  const content = [{ _id: "content", creator: owner._id, title: "Locked", description: "", contentType: "IMAGE", accessLevel: "PAY_PER_VIEW", coinPrice: 10, status: "PUBLISHED", media: [{ assetId: "secret", secureUrl: "https://secret" }] }];
  const result = serializeUnifiedProfile({ owner, roleProfile, viewer: null, content });
  assert.equal(result.publicContent[0].locked, true);
  assert.equal(JSON.stringify(result.publicContent).includes("https://secret"), false);
});

test("public profile serialization does not grant admin media access", () => {
  const content = [{ _id: "content", creator: owner._id, title: "Locked", description: "", contentType: "IMAGE", accessLevel: "SUBSCRIBER_ONLY", status: "PUBLISHED", media: [{ assetId: "secret", secureUrl: "https://secret" }] }];
  const result = serializeUnifiedProfile({ owner, roleProfile, viewer: { _id: "admin", role: "admin" }, content });
  assert.equal(result.publicContent[0].locked, true);
  assert.equal(JSON.stringify(result.publicContent).includes("https://secret"), false);
});

test("profile contract separates published Seens, planets, and legacy content", () => {
  const snapshot = { metadata: { title: "Structured", summary: "", description: "", category: "", tags: [], pricing: {}, planet: {} }, chapters: [{ stableChapterId: "c", order: 0, title: "C", isPreview: true, blocks: [] }], version: 1, frozenAt: new Date() };
  const seen = { _id: "seen", creator: owner._id, kind: "SEEN", status: "PUBLISHED", publishedSnapshot: snapshot };
  const world = { _id: "world", creator: owner._id, kind: "WORLD", status: "PUBLISHED", publishedSnapshot: snapshot };
  const result = serializeUnifiedProfile({ owner, roleProfile, viewer: null, content: [], seens: [seen], planets: [world] });
  assert.equal(result.seens.length, 1); assert.equal(result.planets.length, 1); assert.equal(result.publicContent.length, 0);
});

test("pending paid Seen is visible only on its creator's own profile", () => {
  const submittedSnapshot = { metadata: { title: "Awaiting approval", summary: "", description: "", category: "Lifestyle", tags: [], pricing: { mode: "ONE_TIME", starsAmount: 90 } }, chapters: [{ stableChapterId: "preview", order: 0, title: "Preview", isPreview: true, blocks: [] }], version: 1, frozenAt: new Date() };
  const pending = { _id: "pending-seen", creator: owner._id, kind: "SEEN", status: "PENDING_REVIEW", pricing: { mode: "ONE_TIME", starsAmount: 90 }, submittedSnapshot };
  const own = serializeUnifiedProfile({ owner, roleProfile, viewer: owner, seens: [pending] });
  assert.equal(own.seens.length, 1);
  assert.equal(own.seens[0].status, "PENDING_REVIEW");
  assert.equal(own.seens[0].title, "Awaiting approval");
  const visitor = serializeUnifiedProfile({ owner, roleProfile, viewer: { _id: "visitor", role: "fan" }, seens: [pending] });
  assert.equal(visitor.seens.length, 0);
});

test("profile contract exposes only intentional Profile Media", () => {
  const result = serializeUnifiedProfile({
    owner: { ...owner, avatar: "https://example.com/avatar.jpg" },
    roleProfile: { ...roleProfile, coverPhoto: "https://example.com/cover.jpg" },
    viewer: null,
    media: [{ id: "media-id", type: "image", url: "https://example.com/media.jpg", sourceType: "direct" }],
  });
  assert.equal(result.media.length, 1);
  assert.equal(result.media[0].url, "https://example.com/media.jpg");
  assert.equal(JSON.stringify(result.media).includes("avatar.jpg"), false);
  assert.equal(JSON.stringify(result.media).includes("cover.jpg"), false);
  assert.equal("photos" in result, false);
});

test("profile planets expose active premium membership access to the subscribed viewer", () => {
  const snapshot = { metadata: { title: "Inner Room", summary: "", description: "", category: "", tags: [], pricing: { mode: "MONTHLY", starsAmount: 190 }, planet: { emoji: "🪐" } }, chapters: [{ stableChapterId: "free", order: 0, title: "Free", isPreview: true, blocks: [] }, { stableChapterId: "private", order: 1, title: "Private", isPreview: false, blocks: [] }], version: 1, frozenAt: new Date() };
  const planet = { _id: "premium-world", creator: owner._id, kind: "PREMIUM_WORLD", status: "PUBLISHED", publishedSnapshot: snapshot };
  const result = serializeUnifiedProfile({ owner, roleProfile, viewer: { _id: "fan", role: "fan" }, planets: [planet], premiumMembershipPublicationId: "premium-world" });
  assert.equal(result.planets[0].access, "ACTIVE_PREMIUM_MEMBER");
  assert.equal(result.planets[0].locked, false);
  const subscribed = serializeUnifiedProfile({ owner, roleProfile, viewer: { _id: "fan", role: "fan" }, planets: [planet], premiumMembershipPublicationId: "premium-world", viewerWorldMembership: { premiumPublication: "premium-world", memberNumber: 49, currentPeriodEnd: "2099-01-01" } });
  assert.equal(subscribed.planets[0].viewer.memberNumber, 49);
  assert.equal(subscribed.planets[0].viewer.isMember, true);
  const visitor = serializeUnifiedProfile({ owner, roleProfile, planets: [planet] });
  assert.equal(visitor.planets[0].viewer.memberNumber, null);
  assert.equal(visitor.planets[0].viewer.isMember, false);
});

test("creator profile experiences expose their active owner count", () => {
  const snapshot = { metadata: { title: "Course", summary: "", description: "", category: "", tags: [], pricing: { mode: "ONE_TIME", starsAmount: 190 } }, chapters: [], version: 1, frozenAt: new Date() };
  const experience = { _id: "experience-id", creator: owner._id, kind: "EXPERIENCE", status: "PUBLISHED", publishedSnapshot: snapshot };
  const result = serializeUnifiedProfile({
    owner,
    roleProfile,
    viewer: null,
    experiences: [experience],
    experienceOwnerCounts: new Map([["experience-id", 7]]),
  });
  assert.equal(result.experiences[0].ownerCount, 7);
});

test("an active World membership opens only Experiences included in that World", () => {
  const snapshot = { metadata: { title: "Course", summary: "", description: "", category: "", tags: [], pricing: { mode: "ONE_TIME", starsAmount: 190 } }, chapters: [{ stableChapterId: "one", order: 0, title: "One", isPreview: false, blocks: [] }, { stableChapterId: "two", order: 1, title: "Two", isPreview: false, blocks: [] }], version: 1, frozenAt: new Date() };
  const included = { _id: "included-experience", creator: owner._id, kind: "EXPERIENCE", status: "PUBLISHED", publishedSnapshot: snapshot };
  const separate = { ...included, _id: "separate-experience" };
  const result = serializeUnifiedProfile({
    owner,
    roleProfile,
    viewer: { _id: "fan", role: "fan" },
    experiences: [included, separate],
    membershipIncludedExperienceIds: new Set(["included-experience"]),
  });
  assert.equal(result.experiences[0].access, "ACTIVE_PREMIUM_MEMBER");
  assert.equal(result.experiences[0].locked, false);
  assert.equal(result.experiences[0].paymentAvailable, false);
  assert.equal(result.experiences[1].access, "PUBLIC_PREVIEW");
  assert.equal(result.experiences[1].locked, true);
  assert.equal(result.experiences[1].paymentAvailable, true);
});

test("an active World membership opens only Paid Seens included in that World", () => {
  const snapshot = { metadata: { title: "Paid Seen", summary: "", description: "", category: "", tags: [], pricing: { mode: "ONE_TIME", starsAmount: 190 } }, chapters: [{ stableChapterId: "one", order: 0, title: "One", isPreview: true, blocks: [] }, { stableChapterId: "two", order: 1, title: "Two", isPreview: false, blocks: [] }], version: 1, frozenAt: new Date() };
  const included = { _id: "included-seen", creator: owner._id, kind: "SEEN", status: "PUBLISHED", pricing: snapshot.metadata.pricing, publishedSnapshot: snapshot };
  const separate = { ...included, _id: "separate-seen" };
  const result = serializeUnifiedProfile({ owner, roleProfile, viewer: { _id: "fan", role: "fan" }, seens: [included, separate], membershipIncludedExperienceIds: new Set(["included-seen"]), premiumMembershipPublicationId: "premium-world" });
  assert.equal(result.seens[0].access, "ACTIVE_PREMIUM_MEMBER");
  assert.equal(result.seens[0].paymentAvailable, false);
  assert.equal(result.seens[0].chapters.every((chapter) => !chapter.locked), true);
  assert.equal(result.seens[1].access, "PUBLIC_PREVIEW");
  assert.equal(result.seens[1].paymentAvailable, true);
});

test("profile contract exposes reposted Seen metadata", () => {
  const snapshot = { metadata: { title: "Shared Seen", summary: "", description: "", category: "", tags: [], pricing: {}, planet: {} }, chapters: [{ stableChapterId: "c", order: 0, title: "C", isPreview: true, blocks: [] }], version: 1, frozenAt: new Date() };
  const sharedAt = new Date();
  const seen = { _id: "seen", creator: owner._id, kind: "SEEN", status: "PUBLISHED", publishedSnapshot: snapshot, shareId: "share-id", shareCaption: "nice", feedCreatedAt: sharedAt, sharedBy: { id: owner._id, name: owner.name } };
  const result = serializeUnifiedProfile({ owner, roleProfile, viewer: null, content: [], sharedSeens: [seen] });
  assert.equal(result.sharedSeens.length, 1);
  assert.equal(result.sharedSeens[0].shareId, "share-id");
  assert.equal(result.sharedSeens[0].shareCaption, "nice");
  assert.equal(result.sharedSeens[0].feedCreatedAt, sharedAt);
});

test("creator profile exposes relationship counts and viewer state", () => {
  const result = serializeUnifiedProfile({ owner, roleProfile: { ...roleProfile, directAccessEnabled: true, directAccessPriceStars: 200 }, viewer: { _id: "fan-id", role: "fan" }, followerCount: 12, followingCount: 4, seenByCount: 6, viewerSeeSignalSent: true, viewerRelationships: [{ type: "FOLLOW" }, { type: "SEE_SIGNAL" }] });
  assert.deepEqual(result.publicMetrics, { publishedContentCount: 0, followerCount: 12, followingCount: 4, seenByCount: 6, supporterCount: 0 });
  assert.deepEqual(result.viewerRelationship, { following: true, seeSignalSent: true });
  assert.equal(result.viewerCapabilities.canFollow, true);
  assert.deepEqual(result.profile.directAccess, { enabled: true, priceStars: 200, durationHours: 48, messageLimit: 3, callEnabled: false, callsAvailable: true, callsUnavailableReason: "", callPriceStars: 500, callDurationMinutes: 5 });
});
