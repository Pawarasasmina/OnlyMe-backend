import test from "node:test";
import assert from "node:assert/strict";
import { APP_COIN_PACKS, MAX_PACK_BONUS_RATIO, priceWithTax, WEB_COIN_PACKS, WEB_COIN_USD } from "./coinPackService.js";

test("web coin catalogue follows 1.49 dollars per 10 purchased coins with bonuses of at most 10%", () => {
  assert.equal(WEB_COIN_USD, 0.149);
  assert.deepEqual(WEB_COIN_PACKS.map(({ stars, bonusStars, subtotalUsd }) => [stars, bonusStars, subtotalUsd]), [
    [50, 0, 7.49], [100, 5, 14.99], [300, 20, 44.99], [500, 50, 74.49], [1000, 100, 148.99], [2500, 250, 372.49],
  ]);
});

test("manual web tax is added and rounded to cents", () => {
  assert.deepEqual(priceWithTax(14.99, 10), { subtotalUsd: 14.99, taxPercent: 10, taxUsd: 1.5, totalUsd: 16.49 });
});

test("B11: pack bonus is web only and never above 10%", () => {
  for (const pack of WEB_COIN_PACKS) assert.ok(pack.bonusStars <= pack.stars * MAX_PACK_BONUS_RATIO, `${pack.id} bonus is above 10%`);
  for (const pack of APP_COIN_PACKS) assert.equal(pack.bonusStars, 0);
  assert.equal(APP_COIN_PACKS.find((pack) => pack.stars === 100).priceUsd, 19.99);
});
