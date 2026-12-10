import test from "node:test";
import assert from "node:assert/strict";
import { v2 as cloudinary } from "cloudinary";
import { worldCoverCropTransforms, worldCoverTrimTransforms } from "./worldCoverCrop.js";

test("existing web covers retain their upload behavior without a crop", () => {
  assert.deepEqual(worldCoverCropTransforms(undefined), []);
  assert.deepEqual(worldCoverCropTransforms(""), []);
});

test("cover crop applies the selected source rectangle before 1280x720 output", () => {
  const transforms = worldCoverCropTransforms(JSON.stringify({ x: .25, y: 0, width: .5, height: 1 }));
  assert.deepEqual(transforms, [
    { crop: "crop", x: "0.25000000", y: "0.00000000", width: "0.50000000", height: "1.00000000" },
    { crop: "fill", width: 1280, height: 720 },
  ]);
  for (const resource_type of ["image", "video"]) {
    const url = cloudinary.url("world-cover", { cloud_name: "test", resource_type, transformation: transforms });
    assert.match(url, /c_crop,h_1\.00000000,w_0\.50000000,x_0\.25000000,y_0\.00000000\/c_fill,h_720,w_1280/);
  }
});

test("invalid or out-of-bounds crop coordinates are rejected", () => {
  for (const crop of ["not-json", {}, [], { x: -.1, y: 0, width: .5, height: 1 }, { x: .8, y: 0, width: .5, height: 1 }, { x: 0, y: 0, width: 0, height: 1 }, { x: 0, y: 0, width: "1", height: 1 }, { x: 0, y: Infinity, width: 1, height: 1 }]) assert.throws(() => worldCoverCropTransforms(crop), /crop/);
});

test("long source videos are trimmed to the chosen segment before cropping", () => {
  assert.deepEqual(worldCoverTrimTransforms(undefined), []);
  assert.deepEqual(worldCoverTrimTransforms('{"start":65.5,"end":90}'), [{ start_offset: 65.5, end_offset: 90 }]);
  assert.deepEqual(worldCoverTrimTransforms({ start: 120, end: 150 }), [{ start_offset: 120, end_offset: 150 }]);
  for (const trim of ["bad-json", {}, { start: -1, end: 20 }, { start: 10, end: 10 }, { start: 0, end: 31 }, { start: Infinity, end: 90 }, { start: "10", end: 20 }]) assert.throws(() => worldCoverTrimTransforms(trim), /trim|segment/);
});
