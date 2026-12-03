import test from "node:test";
import assert from "node:assert/strict";
import Notification from "../models/Notification.js";
import FanProfile from "../models/FanProfile.js";
import CreatorProfile from "../models/CreatorProfile.js";
import { getGiftThanks, acknowledgeGiftThanks } from "./giftThanksController.js";
const id = "507f1f77bcf86cd799439011";
const query = value => ({ select() { return this; }, sort() { return this; }, skip() { return this; }, limit() { return this; }, populate() { return this; }, lean: async () => value });
async function invoke(handler, extra = {}) {
  let result;
  await handler({ user: { _id: "viewer" }, query: {}, params: {}, app: { get: () => null }, ...extra }, { status(code) { this.code = code; return this; }, json(body) { result = { code: this.code, data: body.data }; } }, error => { throw error; });
  return result;
}
test("Thanks queries only the viewer's gift notifications, with normal bounded pagination", async t => {
  t.mock.method(FanProfile, "findOne", () => query({ notificationPreferences: {} }));
  t.mock.method(CreatorProfile, "findOne", () => query(null));
  t.mock.method(Notification, "find", filter => {
    assert.deepEqual(filter, { user: "viewer", type: "gift_thanks" });
    const q = query([{ _id: id, actor: { _id: "creator", name: "Creator", username: "creator", avatar: "/avatar.jpg" }, title: "Thanks", message: "Thank you", metadata: { giftName: "Rose" }, readAt: null }]);
    q.skip = value => { assert.equal(value, 10); return q; };
    q.limit = value => { assert.equal(value, 10); return q; };
    q.sort = value => { assert.deepEqual(value, { createdAt: -1, _id: -1 }); return q; };
    return q;
  });
  t.mock.method(Notification, "countDocuments", async () => 25);
  const { data } = await invoke(getGiftThanks, { query: { page: "2", limit: "10" } });
  assert.equal(data.total, 25); assert.equal(data.pageInfo.hasMore, true); assert.equal(data.pageInfo.nextPage, 3);
  assert.equal(data.items[0].id, `notification-${id}`); assert.equal(data.items[0].relatedCreator.username, "creator"); assert.equal(data.items[0].metadata.giftName, "Rose");
});
test("Thanks retains the creator profile preference precedence and skips suppressed gifts", async t => {
  t.mock.method(FanProfile, "findOne", () => query({ notificationPreferences: { gifts: true } }));
  t.mock.method(CreatorProfile, "findOne", () => query({ notificationPreferences: { gifts: false } }));
  t.mock.method(Notification, "find", () => { throw new Error("Must not query suppressed notifications"); });
  const { data } = await invoke(getGiftThanks);
  assert.equal(data.total, 0); assert.deepEqual(data.items, []); assert.equal(data.pageInfo.hasMore, false);
});
test("acknowledgement is scoped to the viewer and gift-thanks type without loading activity", async t => {
  t.mock.method(Notification, "findOneAndUpdate", (filter, update) => {
    assert.deepEqual(filter, { _id: id, user: "viewer", type: "gift_thanks" });
    assert.ok(update.$set.readAt instanceof Date);
    return query({ acknowledgedAt: update.$set.readAt });
  });
  assert.equal((await invoke(acknowledgeGiftThanks, { params: { id: `notification-${id}` } })).data.acknowledged, true);
});
test("invalid or another user's thanks cannot be acknowledged", async t => {
  assert.equal((await invoke(acknowledgeGiftThanks, { params: { id: "invalid" } })).code, 404);
  t.mock.method(Notification, "findOneAndUpdate", () => query(null));
  assert.equal((await invoke(acknowledgeGiftThanks, { params: { id } })).code, 404);
});
