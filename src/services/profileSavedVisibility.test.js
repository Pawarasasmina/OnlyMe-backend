import assert from "node:assert/strict";
import test from "node:test";
import { canViewProfileSaved } from "./profileSavedVisibility.js";

test("saved places privacy controls saved content for owners, followers and visitors", () => {
  for (const visibility of ["everyone", "followers", "only_me"]) {
    assert.equal(canViewProfileSaved({ ownerId: "owner", viewerId: "owner", visibility }), true);
  }
  assert.equal(canViewProfileSaved({ ownerId: "owner", visibility: "everyone" }), true);
  assert.equal(canViewProfileSaved({ ownerId: "owner", viewerId: "visitor", visibility: "followers", following: true }), true);
  assert.equal(canViewProfileSaved({ ownerId: "owner", visibility: "followers", following: true }), false);
  assert.equal(canViewProfileSaved({ ownerId: "owner", viewerId: "visitor", visibility: "followers" }), false);
  assert.equal(canViewProfileSaved({ ownerId: "owner", viewerId: "visitor", visibility: "only_me", following: true }), false);
  assert.equal(canViewProfileSaved({ ownerId: "owner", viewerId: "visitor", visibility: "everyone", blocked: true }), false);
  assert.equal(canViewProfileSaved({ ownerId: "owner", viewerId: "visitor", visibility: "invalid" }), false);
});
