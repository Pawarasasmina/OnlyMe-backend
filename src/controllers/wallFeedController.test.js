import assert from "node:assert/strict";
import test from "node:test";
import mongoose from "mongoose";
import FeedPost from "../models/FeedPost.js";
import UserBlock from "../models/UserBlock.js";
import { listFeedPosts, postControllerTestUtils } from "./postController.js";

test('recommended Wall ranks a bounded lightweight pool and hydrates only the selected page', async t => {
  const viewer = new mongoose.Types.ObjectId(), blocked = new mongoose.Types.ObjectId();
  const author = { _id: new mongoose.Types.ObjectId(), name: 'Author', avatar: '/real.jpg' };
  const posts = Array.from({ length: 6 }, (_, i) => ({ _id: new mongoose.Types.ObjectId(), author, text: `Note ${i}`, topic: 'Learning', comments: [] }));
  const rows = posts.map(post => ({ _id: post._id, __activity: { shareId: null, createdAt: new Date() } }));
  let hydrateIds, cutoff, selectedFields;
  t.mock.method(UserBlock, 'find', () => ({ select: () => ({ lean: async () => [{ blocker: viewer, blocked }] }) }));
  t.mock.method(postControllerTestUtils, 'getActiveRecommendationConfig', async () => ({ config: { rules: { candidateLimit: 200 } } }));
  t.mock.method(FeedPost, 'aggregate', pipeline => {
    assert.equal(pipeline.at(-1).$facet.items[1].$limit, 200);
    assert.ok(pipeline[0].$match.author.$nin.includes(blocked));
    cutoff = pipeline.find(stage => stage.$match?.['__activity.createdAt'])?.$match['__activity.createdAt'].$lte;
    return { allowDiskUse: async () => [{ items: rows, total: [{ count: 6 }] }] };
  });
  t.mock.method(FeedPost, 'find', filter => {
    let light = false;
    const query = { select(fields) { selectedFields = fields; light = true; return this; }, populate() { return this; }, async lean() { if (light) return posts; hydrateIds = filter._id.$in; return posts.filter(post => hydrateIds.some(id => String(id) === String(post._id))); } };
    return query;
  });
  t.mock.method(postControllerTestUtils, 'recommendationFeedPage', async ({ loadCandidates }) => {
    const pool = await loadCandidates(0, 201);
    assert.equal(pool.items.length, 6);
    assert.equal(pool.hasMore, false);
    return { entries: [posts[4], posts[1]].map(post => ({ id: String(post._id), recommendation: { bucket: 'interest' } })), recommendation: { batchId: 'selected-page' }, hasMore: true };
  });
  const res = { status() { return this; }, json(body) { this.body = body; return this; } };
  let error;
  await listFeedPosts({ user: { _id: viewer }, query: { recommend: '1', sort: 'popular', refreshToken: `${Date.now() - 1000}-test`, limit: 2 } }, res, value => { error = value; });
  assert.ifError(error);
  assert.ok(cutoff instanceof Date);
  assert.equal(selectedFields.includes('comments'), false);
  assert.equal(hydrateIds.length, 2);
  assert.deepEqual(res.body.data.items.map(item => String(item.id)), [String(posts[4]._id), String(posts[1]._id)]);
  assert.equal(res.body.data.recommendation.batchId, 'selected-page');
});
test.beforeEach(t => { t.mock.method(postControllerTestUtils, "businessOfferVisibilityFilter", async () => ({})); t.mock.method(postControllerTestUtils, "getRecommendationExclusions", async () => ({ accounts: new Set(), items: new Set() })); });

test("Wall endpoint applies combined filters and preserves aggregate order for posts and shares", async (t) => {
  t.mock.method(postControllerTestUtils, "personalizeCandidates", async ({ items }) => ({ items, recommendation: null }));
  const viewer = new mongoose.Types.ObjectId();
  const blocked = new mongoose.Types.ObjectId();
  const author = { _id: new mongoose.Types.ObjectId(), name: "Author", username: "author" };
  const postA = { _id: new mongoose.Types.ObjectId(), author, text: "A", postType: "Looking for", topic: "Services", location: "Dubai", comments: [] };
  const postB = { ...postA, _id: new mongoose.Types.ObjectId(), text: "B" };
  const shareId = new mongoose.Types.ObjectId();
  t.mock.method(UserBlock, "find", () => ({ select: () => ({ lean: async () => [{ blocker: viewer, blocked }] }) }));
  let pipeline;
  t.mock.method(FeedPost, "aggregate", (value) => {
    pipeline = value;
    return { allowDiskUse: async () => [{ items: [
      { _id: postB._id, __activity: { shareId, createdAt: new Date(), caption: "Helpful", user: author._id }, __sharer: author },
      { _id: postA._id, __activity: { shareId: null } },
    ], total: [{ count: 5 }] }] };
  });
  t.mock.method(FeedPost, "find", () => ({ populate: () => ({ lean: async () => [postA, postB] }) }));
  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  let error;
  await listFeedPosts({ user: { _id: viewer }, query: { type: "looking_for", topic: "services", sort: "popular", scope: "city", location: "Dubai", page: 2, limit: 2 } }, res, (value) => { error = value; });
  assert.ifError(error);
  assert.equal(res.code, 200);
  assert.deepEqual(pipeline[0].$match.author.$nin, [blocked]);
  assert.equal(pipeline[0].$match["hiddenBy.user"].$ne, viewer);
  assert.equal(pipeline[0].$match.$and.length, 3);
  assert.equal(pipeline.find((stage) => stage.$sort).$sort.__popularity, -1);
  assert.equal(pipeline.at(-1).$facet.items[0].$skip, 2);
  assert.equal(res.body.data.items[0].id, `share-${shareId}`);
  assert.equal(res.body.data.items[0].shareCaption, "Helpful");
  assert.equal(String(res.body.data.items[1].id), String(postA._id));
  assert.deepEqual(res.body.data.pagination, { page: 2, limit: 2, total: 5, pages: 3 });
});

for (const sort of [undefined, "recent"]) {
  test(`Wall ${sort || "default"} keeps a new post above old shares on every fetch`, async (t) => {
    t.mock.method(postControllerTestUtils, "personalizeCandidates", async () => {
      assert.fail("Recent feeds must not be reordered by recommendations");
    });
    const viewer = new mongoose.Types.ObjectId();
    const author = { _id: viewer, name: "Viewer", username: "viewer" };
    const newest = { _id: new mongoose.Types.ObjectId(), author, text: "New note", comments: [] };
    const older = { ...newest, _id: new mongoose.Types.ObjectId(), text: "Older note" };
    const shareId = new mongoose.Types.ObjectId();
    t.mock.method(UserBlock, "find", () => ({ select: () => ({ lean: async () => [] }) }));
    t.mock.method(FeedPost, "aggregate", (pipeline) => {
      assert.equal(pipeline.find((stage) => stage.$sort).$sort["__activity.createdAt"], -1);
      return { allowDiskUse: async () => [{ items: [
        { _id: newest._id, __activity: { shareId: null } },
        { _id: older._id, __activity: { shareId, createdAt: new Date("2026-10-17"), user: viewer }, __sharer: author },
      ], total: [{ count: 2 }] }] };
    });
    // Hydration order is deliberately different from the sorted activity order.
    t.mock.method(FeedPost, "find", () => ({ populate: () => ({ lean: async () => [older, newest] }) }));
    for (let fetch = 0; fetch < 2; fetch += 1) {
      const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
      let error;
      await listFeedPosts({ user: { _id: viewer }, query: { ...(sort ? { sort } : {}), page: 1, limit: 20 } }, res, (value) => { error = value; });
      assert.ifError(error);
      assert.equal(res.code, 200);
      assert.equal(String(res.body.data.items[0].id), String(newest._id));
      assert.equal(res.body.data.items[1].id, `share-${shareId}`);
      assert.equal(res.body.data.recommendation, null);
    }
  });
}
