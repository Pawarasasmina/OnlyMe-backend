import test from "node:test";
import assert from "node:assert/strict";
import { orderWithBoosts } from "./discoverBoostService.js";

const slides = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => ({ creator: { id } }));
const ids = (list) => list.map((slide) => slide.creator.id).join("");

test("no boosts keeps order", () => assert.equal(ids(orderWithBoosts(slides, [])), "abcdefgh"));
test("weight lifts a creator", () => assert.equal(ids(orderWithBoosts(slides, [{ creator: "g", weight: 2 }])), "abcgdefh"));
test("pins come first in pin order", () => {
  const out = orderWithBoosts(slides, [{ creator: "h", pinned: true, weight: 1, createdAt: "2026-12-02" }, { creator: "e", pinned: true, weight: 1, createdAt: "2026-12-01" }]);
  assert.equal(ids(out), "ehabcdfg");
  assert.equal(out[0].featured, true);
});
