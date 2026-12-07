import assert from "node:assert/strict";
import test from "node:test";
import User from "../models/User.js";
import CreatorProfile from "../models/CreatorProfile.js";
import ProfileRelationship from "../models/ProfileRelationship.js";
import UserBlock from "../models/UserBlock.js";
import SeenEngagement from "../models/SeenEngagement.js";
import WallEngagement from "../models/WallEngagement.js";
import WallShareEngagement from "../models/WallShareEngagement.js";
import FeedPost from "../models/FeedPost.js";
import Publication from "../models/Publication.js";
import PublicationPreference from "../models/PublicationPreference.js";
import { getProfileSaved } from "./unifiedProfileController.js";

const owner = { _id: "507f1f77bcf86cd799439011", role: "creator", creatorApprovalStatus: "approved" };
const viewer = { _id: "507f1f77bcf86cd799439012", role: "fan" };
const query = value => ({ select() { return this; }, sort() { return this; }, limit() { return this; }, populate() { return this; }, async lean() { return value; } });
for (const scenario of [{ name: "Only me", visibility: "only_me", user: viewer, following: true }, { name: "non-follower", visibility: "followers", user: viewer }, { name: "anonymous follower visibility", visibility: "followers" }, { name: "blocked visitor", visibility: "everyone", user: viewer, blocked: true }]) {
  test(`direct saved endpoint denies ${scenario.name} before reading bookmarks`, async t => {
    t.mock.method(User, "findOne", async () => owner);
    t.mock.method(CreatorProfile, "findOne", () => query({ privacySettings: { savedPlacesVisibility: scenario.visibility } }));
    t.mock.method(ProfileRelationship, "exists", async () => Boolean(scenario.following));
    t.mock.method(UserBlock, "exists", async () => Boolean(scenario.blocked));
    const reads = t.mock.method(SeenEngagement, "find", () => { throw Error("Bookmarks must not be read"); });
    let denied;
    await getProfileSaved({ params: { username: "creator" }, query: {}, user: scenario.user }, {}, error => { denied = error; });
    assert.equal(denied?.statusCode, 403);
    assert.equal(denied?.code, "PROFILE_SAVED_PRIVATE");
    assert.equal(reads.mock.callCount(), 0);
  });
}
test("Everyone allows an anonymous visitor and reads the profile owner's bookmarks", async t => {
  t.mock.method(User, "findOne", async () => owner);
  t.mock.method(CreatorProfile, "findOne", () => query({ privacySettings: { savedPlacesVisibility: "everyone" } }));
  const reads = t.mock.method(SeenEngagement, "find", () => query([]));
  for (const model of [WallEngagement, WallShareEngagement, FeedPost]) t.mock.method(model, "find", () => query([]));
  let payload, failure;
  const res = { status(code) { assert.equal(code, 200); return this; }, json(value) { payload = value; } };
  await getProfileSaved({ params: { username: "creator" }, query: {} }, res, error => { failure = error; });
  assert.equal(failure, undefined);
  assert.equal(String(reads.mock.calls[0].arguments[0].user), owner._id);
  assert.deepEqual(payload.data.seens, []);
  assert.deepEqual(payload.data.wallPosts, []);
});

test("public saved Seens are serialized for the visitor, without the saver's paid access", async t => {
  const publicationId = "507f1f77bcf86cd799439013";
  t.mock.method(User, "findOne", async () => owner);
  t.mock.method(User, "findById", () => query({ status: "active" }));
  t.mock.method(CreatorProfile, "findOne", () => query({ privacySettings: { savedPlacesVisibility: "everyone" } }));
  t.mock.method(SeenEngagement, "find", () => query([{ publication: publicationId, createdAt: new Date() }]));
  t.mock.method(Publication, "find", () => query([{
    _id: publicationId, kind: "SEEN", creator: { _id: owner._id, name: "Creator" }, status: "PUBLISHED", visibility: "PUBLIC",
    publishedSnapshot: { metadata: { title: "Paid Seen", visibility: "PUBLIC", pricing: { mode: "ONE_TIME", starsAmount: 190 } }, chapters: [{ stableChapterId: "free", title: "Preview", isPreview: true, blocks: [] }, { stableChapterId: "paid", title: "Private chapter", blocks: [{ type: "IMAGE", media: { secureUrl: "https://example.com/secret-private.jpg" } }] }] },
  }]));
  for (const model of [WallEngagement, WallShareEngagement, FeedPost]) t.mock.method(model, "find", () => query([]));
  let payload, failure;
  const res = { status() { return this; }, json(value) { payload = value; } };
  await getProfileSaved({ params: { username: "creator" }, query: {} }, res, error => { failure = error; });
  assert.equal(failure, undefined);
  assert.equal(payload.data.seens.length, 1);
  assert.equal(payload.data.seens[0].viewerSaved, false);
  assert.equal(payload.data.seens[0].chapters[1].locked, true);
  assert.equal(JSON.stringify(payload).includes("secret-private.jpg"), false);
});

for (const scenario of [{ name: "owner with Only me", user: owner, visibility: "only_me", following: false }, { name: "follower", user: viewer, visibility: "followers", following: true }]) {
  test(`saved endpoint allows ${scenario.name} and keeps the saved owner separate from the viewer`, async t => {
    t.mock.method(User, "findOne", async () => owner);
    t.mock.method(CreatorProfile, "findOne", () => query({ privacySettings: { savedPlacesVisibility: scenario.visibility } }));
    t.mock.method(ProfileRelationship, "exists", async filter => { assert.equal(String(filter.actor), scenario.user._id); assert.equal(String(filter.target), owner._id); return scenario.following; });
    t.mock.method(UserBlock, "exists", async () => false);
    for (const model of [UserBlock, PublicationPreference, ProfileRelationship, WallEngagement, WallShareEngagement, FeedPost]) t.mock.method(model, "find", () => query([]));
    const reads = t.mock.method(SeenEngagement, "find", () => query([]));
    let payload, failure;
    const res = { status() { return this; }, json(value) { payload = value; } };
    await getProfileSaved({ params: { username: "creator" }, query: {}, user: scenario.user }, res, error => { failure = error; });
    assert.equal(failure, undefined);
    assert.equal(String(reads.mock.calls[0].arguments[0].user), owner._id);
    assert.deepEqual(payload.data.seens, []);
  });
}
