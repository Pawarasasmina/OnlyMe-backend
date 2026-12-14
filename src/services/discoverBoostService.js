import DiscoverBoost from "../models/DiscoverBoost.js";

// B4: each weight point lifts a boosted card this many places in Discover.
export const BOOST_PLACES_PER_WEIGHT = 2;
let cache = { at: 0, boosts: [] };
const CACHE_MS = 30 * 1000;

export function clearDiscoverBoostCache() { cache = { at: 0, boosts: [] }; }

export async function activeDiscoverBoosts(now = new Date()) {
  if (Date.now() - cache.at < CACHE_MS) return cache.boosts;
  const boosts = await DiscoverBoost.find({ active: true, startsAt: { $lte: now }, endsAt: { $gt: now } }).select("creator weight pinned createdAt targetType targetId").sort({ createdAt: 1 }).lean();
  cache = { at: Date.now(), boosts };
  return boosts;
}

// Pinned creators go first (oldest pin first); boosted creators move up by weight; everyone else keeps their order.
export function orderWithBoosts(slides = [], boosts = [], creatorIdOf = (slide) => String(slide?.creator?.id || "")) {
  if (!boosts.length || !slides.length) return slides;
  const byCreator = new Map();
  for (const boost of boosts) {
    const key = String(boost.creator);
    const current = byCreator.get(key) || { weight: 0, pinnedAt: null };
    current.weight = Math.max(current.weight, Number(boost.weight) || 0);
    if (boost.pinned) current.pinnedAt = Math.min(current.pinnedAt ?? Infinity, new Date(boost.createdAt).getTime());
    byCreator.set(key, current);
  }
  return slides
    .map((slide, index) => {
      const boost = byCreator.get(creatorIdOf(slide));
      return { slide: boost ? { ...slide, featured: true } : slide, index, pinnedAt: boost?.pinnedAt ?? null, rank: index - (boost?.weight || 0) * BOOST_PLACES_PER_WEIGHT };
    })
    .sort((left, right) => {
      if (left.pinnedAt != null || right.pinnedAt != null) {
        if (left.pinnedAt == null) return 1;
        if (right.pinnedAt == null) return -1;
        return left.pinnedAt - right.pinnedAt;
      }
      return left.rank - right.rank || left.index - right.index;
    })
    .map((item) => item.slide);
}

export async function applyDiscoverBoosts(slides) {
  try { return orderWithBoosts(slides, await activeDiscoverBoosts()); }
  catch (error) { console.error("Discover boosts skipped", error); return slides; }
}
