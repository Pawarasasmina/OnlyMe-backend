import test from "node:test";
import assert from "node:assert/strict";
import RecommendationFeed from "../models/RecommendationFeed.js";
import RecommendationBatch from "../models/RecommendationBatch.js";
import RecommendationConfig from "../models/RecommendationConfig.js";
import FanProfile from "../models/FanProfile.js";
import ProfileRelationship from "../models/ProfileRelationship.js";
import AnalyticsEvent from "../models/AnalyticsEvent.js";
import UserInterestProfile from "../models/UserInterestProfile.js";
import { clearRecommendationConfigCache, DEFAULT_RECOMMENDATION_CONFIG } from "./recommendationService.js";
import { feedCutoff, feedWindow, orderFeedCandidates, recommendationFeedPage } from "./recommendationFeedService.js";

const query = value => ({ sort() { return this; }, limit() { return this; }, select() { return this; }, lean: async () => value });
const signals = { topics: new Map(), creatorScores: new Map(), following: new Set(), location: {}, languages: [] };
const candidates = Array.from({ length: 45 }, (_, i) => ({ id: `seen-${i}`, creator: { id: `creator-${i % 3}`, avatar: '/photo.jpg' }, publishedAt: '2026-12-01', category: 'Learning' }));

test('bounded windows continue beyond the first candidate pool and ranking loses no candidates', () => {
  assert.deepEqual(feedWindow(1, 12, 200), { size: 192, skip: 0, start: 0 });
  assert.deepEqual(feedWindow(17, 12, 200), { size: 192, skip: 192, start: 0 });
  const options = { config: DEFAULT_RECOMMENDATION_CONFIG, signals, exposureIds: new Set(), refreshSeed: 'first', surface: 'SEEN' };
  const first = orderFeedCandidates(candidates, options, 5);
  assert.equal(new Set(first.map(item => item.id)).size, 45);
  assert.deepEqual(first, orderFeedCandidates(candidates, options, 5));
  assert.notDeepEqual(first.map(item => item.id), orderFeedCandidates(candidates, { ...options, refreshSeed: 'second' }, 5).map(item => item.id));
});

test('Discover refresh moves previously delivered people behind eligible unseen people', () => {
  const people = candidates.map((item, index) => ({ ...item, id: `discover:person-${index}`, creator: { id: `person-${index}`, avatar: '/photo.jpg' } }));
  const options = { config: DEFAULT_RECOMMENDATION_CONFIG, signals, exposureIds: new Set(), refreshSeed: 'discover-first', surface: 'DISCOVER' };
  const seen = new Set(orderFeedCandidates(people, options, 8).slice(0, 8).map(item => item.id));
  const refreshed = orderFeedCandidates(people, { ...options, refreshSeed: 'discover-refresh', exposureIds: seen }, 8).slice(0, 8);
  assert.equal(refreshed.some(item => seen.has(item.id)), false);
});

test('pagination reuses ranking, isolates accounts and filters, and only records delivered pages', async t => {
  clearRecommendationConfigCache();
  const plans = new Map(), batches = new Map(); let loads = 0;
  t.mock.method(RecommendationConfig, 'findOne', () => query(null));
  t.mock.method(FanProfile, 'findOne', () => query({ interests: ['Learning'] }));
  t.mock.method(ProfileRelationship, 'find', () => query([]));
  t.mock.method(AnalyticsEvent, 'find', () => query([]));
  t.mock.method(UserInterestProfile, 'findOne', () => query(null));
  t.mock.method(RecommendationBatch, 'find', () => query([]));
  t.mock.method(RecommendationFeed, 'findOne', ({ key }) => query(plans.get(key)));
  t.mock.method(RecommendationFeed, 'findOneAndUpdate', ({ key }, update) => { plans.set(key, update.$set); return query(update.$set); });
  t.mock.method(RecommendationBatch, 'findOneAndUpdate', async (key, update) => { const encoded = JSON.stringify(key); if (!batches.has(encoded)) batches.set(encoded, { _id: `batch-${batches.size}`, ...update.$setOnInsert }); return batches.get(encoded); });
  const req = { user: { _id: 'viewer-one', role: 'fan' }, query: { refreshToken: 'one', tab: 'seen' } };
  const loadCandidates = async (skip, limit) => { loads++; return candidates.slice(skip, skip + limit); };
  const get = (page, request = req) => recommendationFeedPage({ req: request, surface: 'SEEN', page, limit: 5, loadCandidates });
  const one = await get(1), two = await get(2);
  assert.equal(loads, 1);
  assert.equal(one.hasMore, true);
  assert.equal(two.entries.some(item => one.entries.some(previous => previous.id === item.id)), false);
  assert.deepEqual(await get(1), one);
  assert.equal(batches.size, 2);
  assert.equal([...batches.values()].every(batch => batch.itemIds.length === 5), true);
  assert.equal((await get(9)).hasMore, false);
  await get(1, { ...req, user: { _id: 'viewer-two' } });
  await get(1, { ...req, query: { ...req.query, category: 'Food' } });
  await get(1, { ...req, query: { ...req.query, refreshToken: 'two' } });
  assert.equal(loads, 4);
  const preview = await get(1, { ...req, recommendationPreview: true });
  assert.equal(preview.recommendation.preview, true);
  assert.equal(preview.recommendation.batchId, undefined);
  clearRecommendationConfigCache();
});

test('refresh watermark excludes future insertions and rejects arbitrary dates', () => {
  const timestamp = Date.now() - 1000;
  assert.equal(feedCutoff({ query: { refreshToken: `${timestamp}-random` } }).getTime(), timestamp);
  const now = Date.now();
  assert.ok(feedCutoff({ query: { refreshToken: 'invalid' } }).getTime() >= now);
});
