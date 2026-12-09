import test from "node:test";
import assert from "node:assert/strict";
import { findOffPlatformMatches } from "./offPlatformFilterService.js";

const flagged = (text) => findOffPlatformMatches(text).length > 0;

test("flags phone numbers, payment links and off-platform wording", () => {
  assert.ok(flagged("call me +971 50 123 4567"));
  assert.ok(flagged("pay here paypal.me/someone"));
  assert.ok(flagged("message me on WhatsApp"));
  assert.ok(flagged("wa(dot)me/971501234567"));
  assert.ok(flagged("just send money to my bank transfer"));
  assert.ok(flagged("join t.me/mychannel"));
});

test("does not flag ordinary text", () => {
  assert.equal(flagged("Loved this Seen, thank you!"), false);
  assert.equal(flagged("See you at 7 tomorrow"), false);
  assert.equal(flagged("I have 2 cats and 3 dogs"), false);
  assert.equal(flagged("Chapter 12 was amazing"), false);
});
