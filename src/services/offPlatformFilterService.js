// B1: off-platform payment filter. Text in DMs, comments, bios and Seens is checked against
// built-in rules plus the admin blocklist. A match never blocks the content: the sender is warned
// and an automatic "Scam" report goes to the Safety Center queue; a repeat within 30 days is urgent.
import MessageReport from "../models/MessageReport.js";
import Notification from "../models/Notification.js";
import OffPlatformRule from "../models/OffPlatformRule.js";

export const REPEAT_WINDOW_DAYS = 30;
export const URGENT_HOURS = 4;

export const BUILT_IN_RULES = Object.freeze([
  { kind: "REGEX", pattern: String.raw`(?:\+?\d[\s().-]?){9,}`, label: "Phone number" },
  ...["wa.me", "whatsapp.com", "chat.whatsapp", "t.me", "telegram.me", "paypal.me", "paypal.com", "cash.app", "venmo.com", "revolut.me", "wise.com/pay", "buymeacoffee.com", "ko-fi.com", "onlyfans.com", "fansly.com"]
    .map((domain) => ({ kind: "DOMAIN", pattern: domain, label: "Payment or messenger link" })),
  ...["pay me on", "pay me via", "pay me through", "pay me with", "send money", "send me money", "send the money", "pay outside", "outside the app", "outside of the app", "off the app",
    "whatsapp me", "message me on whatsapp", "dm me on whatsapp", "text me on whatsapp", "add me on telegram", "message me on telegram", "add me on snap", "my number is", "call me on",
    "bank transfer", "western union", "my iban", "crypto wallet", "usdt"]
    .map((phrase) => ({ kind: "PHRASE", pattern: phrase, label: "Off-platform payment wording" })),
]);

export function normalizeForFilter(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[​-‍﻿]/g, "")
    .replace(/\s*(?:\[|\()\s*dot\s*(?:\]|\))\s*/g, ".")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegex(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

export function compileRule(rule) {
  const pattern = String(rule.pattern || "").trim().toLowerCase();
  if (!pattern) return null;
  try {
    if (rule.kind === "REGEX") return new RegExp(rule.pattern, "i");
    if (rule.kind === "DOMAIN") return new RegExp(`(?:^|[^a-z0-9])${escapeRegex(pattern)}`, "i");
    return new RegExp(`(?:^|\\b)${escapeRegex(pattern)}(?:\\b|$)`, "i");
  } catch {
    return null;
  }
}

export function findOffPlatformMatches(text, rules = BUILT_IN_RULES) {
  const normalized = normalizeForFilter(text);
  if (!normalized) return [];
  const matches = [];
  for (const rule of rules) {
    const regex = rule.compiled || compileRule(rule);
    const found = regex ? normalized.match(regex) : null;
    if (found) matches.push({ label: rule.label || rule.kind, kind: rule.kind, pattern: rule.pattern, sample: found[0].trim().slice(0, 80) });
  }
  return matches;
}

let cache = { at: 0, rules: null };
export function clearOffPlatformRuleCache() { cache = { at: 0, rules: null }; }

async function activeRules() {
  if (cache.rules && Date.now() - cache.at < 60_000) return cache.rules;
  const custom = await OffPlatformRule.find({ active: true }).select("kind pattern label").lean();
  const rules = [...BUILT_IN_RULES, ...custom].map((rule) => ({ ...rule, compiled: compileRule(rule) })).filter((rule) => rule.compiled);
  cache = { at: Date.now(), rules };
  return rules;
}

// Never throws: the filter must not break sending a message, posting or saving a profile.
export async function screenOffPlatform({ user, text, scope, surface, target = {} }) {
  try {
    if (!user?._id || user.role === "admin" || !text) return { flagged: false };
    const matches = findOffPlatformMatches(text, await activeRules());
    if (!matches.length) return { flagged: false };
    const since = new Date(Date.now() - REPEAT_WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const previous = await MessageReport.countDocuments({ reportedUser: user._id, source: "AUTOMATED_FILTER", createdAt: { $gte: since } });
    const repeat = previous > 0;
    const labels = [...new Set(matches.map((m) => m.label))].join(", ");
    const details = `Off-platform payment filter (${surface}): ${labels}${repeat ? ` — repeat within ${REPEAT_WINDOW_DAYS} days, strike recommended` : ""}`;
    let report = null;
    try {
      report = await MessageReport.create({
        reporter: null,
        reportedUser: user._id,
        scope,
        source: "AUTOMATED_FILTER",
        reason: "SCAM",
        details,
        snapshot: { text: String(text).slice(0, 2000), surface, matches, filteredAt: new Date() },
        ...target,
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // One automatic report per item (e.g. a profile) is allowed by the report indexes:
      // update that case instead — reopen it if it was already closed.
      report = await MessageReport.findOne({ reporter: null, reportedUser: user._id, scope, source: "AUTOMATED_FILTER", ...target });
      if (report) {
        const reopened = ["RESOLVED", "CLOSED"].includes(report.status);
        await MessageReport.updateOne({ _id: report._id }, {
          $set: { details: `${details} — flagged again ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC: "${String(text).slice(0, 200)}"${reopened ? " (case reopened)" : ""}`, ...(reopened ? { status: "RECEIVED" } : {}) },
        });
      }
    }
    // The report model sets priority from the reason (Scam = standard); escalate repeats afterwards.
    if (report && repeat) {
      await MessageReport.updateOne({ _id: report._id }, { $set: { priority: "URGENT", priorityRank: 2, dueAt: new Date(Date.now() + URGENT_HOURS * 60 * 60 * 1000) } });
    }
    await Notification.create({
      user: user._id,
      type: "moderation_warning",
      title: "Keep payments on @seen",
      message: "Sharing phone numbers, payment links or asking to be paid outside @seen isn't allowed. Our team has been notified. Repeating this can lead to a strike.",
      severity: "warning",
      dedupeKey: `off-platform:${user._id}:${new Date().toISOString().slice(0, 13)}`,
    }).catch(() => {});
    return { flagged: true, repeat, matches };
  } catch (error) {
    console.error("Off-platform filter failed", { message: error.message });
    return { flagged: false, error: true };
  }
}
