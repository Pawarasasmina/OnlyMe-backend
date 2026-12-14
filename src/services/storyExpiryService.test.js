import test from "node:test";
import assert from "node:assert/strict";
import { PERMANENT_STORY_EXPIRY, STORY_LIFETIME_MS, isPermanentStoryAccount, storyExpiresAt } from "./storyExpiryService.js";

test("real stories expire after 24 hours", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(storyExpiresAt("REAL", now).getTime() - now.getTime(), STORY_LIFETIME_MS);
  assert.equal(isPermanentStoryAccount("REAL"), false);
});

test("demo (seed and test) account stories never expire", () => {
  for (const type of ["SEED", "TEST"]) {
    assert.equal(storyExpiresAt(type, new Date()).toISOString(), PERMANENT_STORY_EXPIRY.toISOString());
    assert.equal(isPermanentStoryAccount(type), true);
  }
});
