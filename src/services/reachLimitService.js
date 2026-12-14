// B2/B3: reach limits and the "new creator" review (first 3 posts reach followers only until approved).
import ReachLimit from "../models/ReachLimit.js";
import Publication from "../models/Publication.js";
import User from "../models/User.js";
import { exclusionState, getRecommendationExclusions } from "./recommendationExclusionService.js";

export const NEW_CREATOR_REVIEW_POSTS = 3;

export async function getReachLimitState() {
  return exclusionState(await ReachLimit.find().select("targetModel targetId").lean());
}

// Exclusions + reach limits: for discovery surfaces (For You, Discover, Wall, search) — not the Friends feed or profiles.
export async function getDiscoveryExclusions() {
  const [excluded, limited] = await Promise.all([getRecommendationExclusions(), getReachLimitState()]);
  return { accounts: new Set([...excluded.accounts, ...limited.accounts]), items: new Set([...excluded.items, ...limited.items]) };
}

// Called after a Seen/World is published. Never throws.
export async function applyNewCreatorReview(publication) {
  try {
    if (!publication?._id || publication.status !== "PUBLISHED") return false;
    const creator = await User.findById(publication.creator).select("recommendationApprovedAt role").lean();
    if (!creator || creator.role === "admin" || creator.recommendationApprovedAt) return false;
    const earlier = await Publication.countDocuments({ creator: publication.creator, status: "PUBLISHED", _id: { $ne: publication._id } });
    if (earlier >= NEW_CREATOR_REVIEW_POSTS) return false;
    await ReachLimit.updateOne(
      { targetModel: "Publication", targetId: publication._id },
      { $setOnInsert: { owner: publication.creator, source: "NEW_CREATOR", label: String(publication.title || "Untitled").slice(0, 200), reason: `New creator — post ${earlier + 1} of ${NEW_CREATOR_REVIEW_POSTS} reaches followers only until a moderator approves it for recommendations` } },
      { upsert: true },
    );
    return true;
  } catch (error) {
    console.error("New creator review failed", { message: error.message });
    return false;
  }
}
