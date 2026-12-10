import crypto from "node:crypto";
import RecommendationFeed from "../models/RecommendationFeed.js";
import RecommendationBatch from "../models/RecommendationBatch.js";
import { buildViewerSignals, getActiveRecommendationConfig, rankCandidates, recentExposureIds } from "./recommendationService.js";

const id = item => String(item.id || item._id);
const signalCache = new Map();
function feedSignals(user, config, version) {
  const key = `${user._id}:${version}`;
  const cached = signalCache.get(key);
  if (cached && cached.until > Date.now()) return cached.promise;
  if (signalCache.size >= 200) signalCache.delete(signalCache.keys().next().value);
  const promise = buildViewerSignals(user, config).catch(error => { signalCache.delete(key); throw error; });
  signalCache.set(key, { promise, until: Date.now() + 15000 });
  return promise;
}
// Rank each page-sized batch, preserving creator diversity without dropping
// candidates from later pages when one creator has many eligible publications.
export function orderFeedCandidates(items, options, limit) {
  const ordered = [], remaining = new Map(items.map(item => [id(item), item]));
  while (remaining.size) {
    const batch = rankCandidates([...remaining.values()], { ...options, config: { ...options.config, rules: { ...options.config.rules, batchSize: limit } } });
    if (!batch.length) break;
    for (const item of batch) { ordered.push({ id: id(item), recommendation: item.recommendation }); remaining.delete(id(item)); }
  }
  return ordered;
}

export function feedWindow(page, limit, candidateLimit) {
  const size = Math.max(limit, Math.floor(Math.min(200, candidateLimit) / limit) * limit);
  const offset = (page - 1) * limit;
  return { size, skip: Math.floor(offset / size) * size, start: offset % size };
}

export function feedCutoff(req) {
  const timestamp = Number(String(req.query.refreshToken || "").split("-")[0]);
  return new Date(Number.isFinite(timestamp) && timestamp > Date.now() - 86400000 && timestamp <= Date.now() ? timestamp : Date.now());
}

// Only identifiers and ranking explanations are cached. Controllers must apply
// current visibility, blocks, moderation and deletion filters again on hydration.
export async function recommendationFeedPage({ req, surface, page, limit, loadCandidates }) {
  const { config, version } = await getActiveRecommendationConfig();
  const window = feedWindow(page, limit, config.rules.candidateLimit);
  const token = String(req.query.refreshToken || crypto.randomUUID()).slice(0, 100);
  const scope = Object.entries(req.query).filter(([key]) => !["page", "limit", "fast", "refreshToken"].includes(key)).sort(([a], [b]) => a.localeCompare(b));
  const key = crypto.createHash("sha256").update(JSON.stringify([String(req.user._id), surface, token, scope, limit, window.skip])).digest("hex");
  let plan = req.recommendationPreview ? null : await RecommendationFeed.findOne({ key, expiresAt: { $gt: new Date() } }).lean();
  if (!plan) {
    const [pool, signals, exposureIds] = await Promise.all([
      loadCandidates(window.skip, window.size + 1), feedSignals(req.user, config, version), recentExposureIds(req.user._id, surface, config),
    ]);
    const candidates = Array.isArray(pool) ? pool : pool.items;
    const order = orderFeedCandidates(candidates.slice(0, window.size), { config, signals, exposureIds, refreshSeed: token, surface }, limit);
    plan = { key, user: req.user._id, order, more: Array.isArray(pool) ? candidates.length > window.size : pool.hasMore, configVersion: version, expiresAt: new Date(Date.now() + 30 * 60_000) };
    if (!req.recommendationPreview) plan = await RecommendationFeed.findOneAndUpdate({ key }, { $set: plan }, { upsert: true, new: true }).lean();
  }
  const entries = plan.order.slice(window.start, window.start + limit);
  const more = window.start + limit < plan.order.length || Boolean(plan.more);
  const recommendation = { configVersion: plan.configVersion, preview: Boolean(req.recommendationPreview) };
  if (!req.recommendationPreview && entries.length) {
    const batchKey = `${key.slice(0, 60)}:${page}`;
    const batch = await RecommendationBatch.findOneAndUpdate({ user: req.user._id, surface, sessionId: batchKey }, { $setOnInsert: {
      configVersion: plan.configVersion, itemIds: entries.map(item => item.id), reasons: Object.fromEntries(entries.map(item => [item.id, item.recommendation?.bucket])), expiresAt: new Date(Date.now() + Math.max(1, config.rules.repeatCooldownDays) * 86400000),
    } }, { upsert: true, new: true });
    recommendation.batchId = String(batch._id);
  }
  return { entries, recommendation, hasMore: more };
}
