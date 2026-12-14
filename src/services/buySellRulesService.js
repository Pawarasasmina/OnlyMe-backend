import FeedPost from "../models/FeedPost.js";
import MessageReport from "../models/MessageReport.js";
import PlatformSetting from "../models/PlatformSetting.js";

// B22: Buy & Sell rules for Wall notes. Matching notes are held for review
// (moderationStatus PENDING_REVIEW, private) using the same hold queue as the
// duplicate-copy check, so moderators approve or remove them in the Safety Center.
export const BUY_SELL_POST_TYPE = "Buy & Sell";
export const BUY_SELL_SETTING_KEY = "wall-buy-sell-rules";
const DAY = 24 * 60 * 60 * 1000;

export const PROHIBITED_CATEGORIES = Object.freeze({
  WEAPONS: ["gun", "guns", "pistol", "rifle", "ammo", "ammunition", "bullets", "taser", "stun gun", "knife set", "crossbow", "firearm"],
  DRUGS: ["weed", "cannabis", "marijuana", "hash", "cocaine", "mdma", "ecstasy", "lsd", "meth", "captagon", "shrooms", "thc"],
  ALCOHOL: ["alcohol", "vodka", "whisky", "whiskey", "beer", "wine", "liquor", "champagne", "tequila", "rum"],
  TOBACCO_VAPES: ["vape", "vapes", "e-cig", "e-cigarette", "cigarettes", "cigars", "shisha tobacco", "nicotine", "iqos", "juul"],
  MEDICINES: ["prescription", "pills", "tramadol", "xanax", "valium", "codeine", "antibiotics", "steroids", "ozempic", "viagra", "insulin"],
  COUNTERFEITS: ["replica", "fake", "first copy", "1st copy", "master copy", "aaa quality", "copy brand", "counterfeit"],
  ANIMALS: ["puppy", "puppies", "kitten", "kittens", "parrot", "falcon", "monkey", "exotic pet", "for adoption fee"],
  ADULT_SERVICES: ["escort", "massage happy ending", "adult service", "sugar daddy", "onlyfans", "nudes", "sexy video"],
  FINANCIAL_CRYPTO: ["crypto", "bitcoin", "usdt", "forex", "investment plan", "guaranteed profit", "double your money", "loan offer", "trading signals"],
  TICKET_RESALE: ["resale ticket", "tickets resale", "ticket above face value", "sold out tickets", "vip tickets"],
});

export const DEFAULT_BUY_SELL_RULES = Object.freeze({ minPrice: 1, maxPrice: 200000, extraKeywords: [], repeatSellerHolds: 2 });

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const keywordPattern = (word) => new RegExp(`(^|[^\\p{L}\\p{N}])${escape(word.toLowerCase())}($|[^\\p{L}\\p{N}])`, "u");

export async function buySellRules() {
  const row = await PlatformSetting.findOne({ key: BUY_SELL_SETTING_KEY }).lean();
  const value = { ...DEFAULT_BUY_SELL_RULES, ...(row?.value || {}) };
  return {
    minPrice: Math.max(0, Number(value.minPrice) || 0),
    maxPrice: Math.max(1, Number(value.maxPrice) || DEFAULT_BUY_SELL_RULES.maxPrice),
    extraKeywords: (Array.isArray(value.extraKeywords) ? value.extraKeywords : []).map((item) => String(item).trim().toLowerCase()).filter(Boolean).slice(0, 300),
    repeatSellerHolds: Math.max(1, Number(value.repeatSellerHolds) || DEFAULT_BUY_SELL_RULES.repeatSellerHolds),
    categories: cleanCategories(value.categories),
  };
}

// Admins can edit each built-in word list; a category not saved yet uses the defaults above.
const cleanWords = (list) => [...new Set((Array.isArray(list) ? list : String(list || "").split(/[\n,]/)).map((item) => String(item).trim().toLowerCase()).filter((item) => item.length >= 2 && item.length <= 60))].slice(0, 300);
export function cleanCategories(saved) {
  const out = {};
  for (const [key, words] of Object.entries(PROHIBITED_CATEGORIES)) out[key] = saved && Object.prototype.hasOwnProperty.call(saved, key) ? cleanWords(saved[key]) : [...words];
  return out;
}

export async function saveBuySellRules(input = {}, updatedBy = null) {
  const minPrice = Math.max(0, Math.floor(Number(input.minPrice) || 0));
  const maxPrice = Math.max(minPrice + 1, Math.floor(Number(input.maxPrice) || DEFAULT_BUY_SELL_RULES.maxPrice));
  const extraKeywords = [...new Set((Array.isArray(input.extraKeywords) ? input.extraKeywords : String(input.extraKeywords || "").split(/[\n,]/)).map((item) => String(item).trim().toLowerCase()).filter((item) => item.length >= 2 && item.length <= 60))].slice(0, 300);
  const repeatSellerHolds = Math.min(10, Math.max(1, Math.floor(Number(input.repeatSellerHolds) || DEFAULT_BUY_SELL_RULES.repeatSellerHolds)));
  const current = (await PlatformSetting.findOne({ key: BUY_SELL_SETTING_KEY }).lean())?.value || {};
  const categories = cleanCategories(input.categories && typeof input.categories === "object" ? input.categories : current.categories);
  const value = { minPrice, maxPrice, extraKeywords, repeatSellerHolds, categories };
  await PlatformSetting.findOneAndUpdate({ key: BUY_SELL_SETTING_KEY }, { $set: { value, updatedBy } }, { upsert: true, new: true, runValidators: true });
  return value;
}

export function findProhibitedItems(text, extraKeywords = [], categories = PROHIBITED_CATEGORIES) {
  const normalized = ` ${String(text || "").toLowerCase().replace(/\s+/g, " ")} `;
  const matches = [];
  for (const [category, words] of Object.entries(categories || PROHIBITED_CATEGORIES)) {
    for (const word of words) if (keywordPattern(word).test(normalized)) matches.push({ category, word });
  }
  for (const word of extraKeywords) if (keywordPattern(word).test(normalized)) matches.push({ category: "ADMIN_LIST", word });
  return matches;
}

export function priceOutsideRange(price, rules) {
  if (price == null || price === "") return false;
  const value = Number(price);
  if (!Number.isFinite(value)) return false;
  return value < rules.minPrice || value > rules.maxPrice;
}

// Returns hold evidence for a Buy & Sell note, or null when it can publish normally.
export async function checkBuySellRules({ userId, postType, text, price, rules = null }) {
  if (postType !== BUY_SELL_POST_TYPE) return null;
  const active = rules || await buySellRules();
  const prohibited = findProhibitedItems(text, active.extraKeywords, active.categories);
  const priceHeld = priceOutsideRange(price, active);
  if (!prohibited.length && !priceHeld) return null;
  const earlierHolds = userId ? await FeedPost.countDocuments({ author: userId, postType: BUY_SELL_POST_TYPE, moderationReason: "BUY_SELL_RULES", createdAt: { $gte: new Date(Date.now() - 30 * DAY) } }) : 0;
  return {
    buySellRules: true,
    prohibited: prohibited.slice(0, 10),
    priceOutsideRange: priceHeld,
    price: price == null || price === "" ? null : Number(price),
    allowedPrice: { min: active.minPrice, max: active.maxPrice },
    repeatSeller: earlierHolds >= active.repeatSellerHolds,
    earlierHolds,
  };
}

export function buySellHoldSummary(evidence = {}) {
  const parts = [];
  if (evidence.prohibited?.length) parts.push(`Possible prohibited item: ${[...new Set(evidence.prohibited.map((item) => item.category.replaceAll("_", " ").toLowerCase()))].join(", ")} ("${evidence.prohibited.map((item) => item.word).slice(0, 3).join('", "')}")`);
  if (evidence.priceOutsideRange) parts.push(`Price ${evidence.price} is outside ${evidence.allowedPrice?.min}–${evidence.allowedPrice?.max}`);
  if (evidence.repeatSeller) parts.push(`Repeat seller: ${evidence.earlierHolds} earlier held Buy & Sell notes in 30 days`);
  return `Buy & Sell rules: ${parts.join(". ")}.`;
}

// Same queue entry shape as the duplicate-copy hold, so approve (no action) restores the note.
export async function queueBuySellReview(post, evidence) {
  if (!evidence) return;
  const details = buySellHoldSummary(evidence);
  const snapshot = { text: post.text, previousVisibility: "public", moderationHold: "BUY_SELL", evidence };
  await MessageReport.updateOne({ feedPost: post._id, source: "AUTOMATED_DUPLICATE", status: { $in: ["RESOLVED", "CLOSED"] } }, { $set: {
    status: "RECEIVED", details, snapshot, dueAt: new Date(Date.now() + (evidence.repeatSeller ? 4 * 60 * 60 * 1000 : DAY)),
  }, $unset: { resolution: 1, resolvedAt: 1, reviewedBy: 1, reviewingAt: 1 } });
  await MessageReport.updateOne({ feedPost: post._id, source: "AUTOMATED_DUPLICATE" }, { $setOnInsert: {
    reporter: null, reportedUser: post.author?._id || post.author, scope: "FEED_POST", feedPost: post._id,
    source: "AUTOMATED_DUPLICATE", reason: "SCAM", status: "RECEIVED", details, snapshot,
    dueAt: new Date(Date.now() + (evidence.repeatSeller ? 4 * 60 * 60 * 1000 : DAY)),
  } }, { upsert: true, runValidators: true });
  if (evidence.repeatSeller) await MessageReport.updateOne({ feedPost: post._id, source: "AUTOMATED_DUPLICATE" }, { $set: { priority: "URGENT", priorityRank: 2 } });
}
