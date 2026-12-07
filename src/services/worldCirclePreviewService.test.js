import test from "node:test";
import assert from "node:assert/strict";
import GroupConversation from "../models/GroupConversation.js";
import { listOwnerWorldCircles } from "./worldCirclePreviewService.js";

test("owner circle list is scoped to this World and excludes deleted and ordinary groups", async t => {
  let filter;
  const query = {
    select(fields) { assert.equal(fields, "name description members"); return this; },
    populate(field, selection) { assert.equal(field, "members"); assert.equal(selection, "name username avatar"); return this; },
    sort(value) { assert.deepEqual(value, { createdAt: 1 }); return this; },
    async lean() { return [{ _id: "circle-1", name: "Ask anything", description: "A private room", members: [{ _id: "owner", name: "Creator", username: "creator", avatar: "avatar.jpg", email: "private@example.com" }, null, { _id: "member", name: "Member" }] }]; },
  };
  t.mock.method(GroupConversation, "find", value => { filter = value; return query; });
  const result = await listOwnerWorldCircles("world-1");
  assert.deepEqual(filter, { premiumWorld: "world-1", isWorldCircle: true, deletedAt: null });
  assert.equal(result[0].id, "circle-1");
  assert.equal(result[0].description, "A private room");
  assert.equal(result[0].memberCount, 3);
  assert.equal(result[0].memberPreview.length, 2);
  assert.equal(result[0].memberPreview[0].email, undefined);
});

test("a World with no circles returns an empty list", async t => {
  const query = { select() { return this; }, populate() { return this; }, sort() { return this; }, async lean() { return []; } };
  t.mock.method(GroupConversation, "find", () => query);
  assert.deepEqual(await listOwnerWorldCircles("world-2"), []);
});
