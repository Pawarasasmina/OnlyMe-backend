import test from "node:test";
import assert from "node:assert/strict";
import { checkBuySellRules, findProhibitedItems, priceOutsideRange, buySellHoldSummary } from "./buySellRulesService.js";

const rules = { minPrice: 1, maxPrice: 200000, extraKeywords: ["iphone box only"], repeatSellerHolds: 2 };

test("finds prohibited items by whole word", () => {
  assert.equal(findProhibitedItems("Selling my vape kit, barely used").length, 1);
  assert.equal(findProhibitedItems("Selling a vapeless humidifier").length, 0);
  assert.equal(findProhibitedItems("Brand new iphone box only", rules.extraKeywords)[0].category, "ADMIN_LIST");
});

test("price range", () => {
  assert.equal(priceOutsideRange(0, rules), true);
  assert.equal(priceOutsideRange(250, rules), false);
  assert.equal(priceOutsideRange(500000, rules), true);
  assert.equal(priceOutsideRange(null, rules), false);
});

test("only Buy & Sell notes are checked", async () => {
  assert.equal(await checkBuySellRules({ postType: "Question", text: "who sells vape", rules }), null);
  assert.equal(await checkBuySellRules({ postType: "Buy & Sell", text: "Sofa for sale", price: 300, rules }), null);
  const held = await checkBuySellRules({ postType: "Buy & Sell", text: "Replica watch", price: 300, rules });
  assert.equal(held.buySellRules, true);
  assert.match(buySellHoldSummary(held), /counterfeits/);
});

test("edited word lists replace the built-in ones", async () => {
  const custom = { ...rules, categories: { ALCOHOL: [], COUNTERFEITS: ["first copy"] } };
  assert.equal(await checkBuySellRules({ postType: "Buy & Sell", text: "Wine glasses set", price: 50, rules: custom }), null);
  assert.ok(await checkBuySellRules({ postType: "Buy & Sell", text: "First copy bag", price: 50, rules: custom }));
});
