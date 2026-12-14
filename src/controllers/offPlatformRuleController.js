// B1: admin management of the off-platform payment filter blocklist.
import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import ApiError from "../utils/ApiError.js";
import { sendResponse } from "../utils/response.js";
import OffPlatformRule from "../models/OffPlatformRule.js";
import AdminAuditEvent from "../models/AdminAuditEvent.js";
import { effectiveAdminRole } from "../middleware/adminPermissionMiddleware.js";
import { BUILT_IN_RULES, clearOffPlatformRuleCache, compileRule, findOffPlatformMatches } from "../services/offPlatformFilterService.js";

const KINDS = ["PHRASE", "DOMAIN", "REGEX"];
const reasonOf = (body) => {
  const reason = String(body?.reason || "").trim();
  if (reason.length < 3 || reason.length > 500) throw new ApiError(400, "A reason between 3 and 500 characters is required");
  return reason;
};
const audit = (req, action, rule, reason, before = null, after = null) => AdminAuditEvent.create({ actor: req.user._id, actorRole: effectiveAdminRole(req.user), action, targetType: "OFF_PLATFORM_RULE", targetId: String(rule._id), reason, before, after });
const view = (rule) => ({ id: rule._id, kind: rule.kind, pattern: rule.pattern, label: rule.label, active: rule.active, createdAt: rule.createdAt, updatedAt: rule.updatedAt });

export const listOffPlatformRules = asyncHandler(async (_req, res) => {
  const rules = await OffPlatformRule.find().sort({ createdAt: -1 }).lean();
  return sendResponse(res, 200, "Off-platform rules fetched", { builtIn: BUILT_IN_RULES, rules: rules.map(view) });
});

export const createOffPlatformRule = asyncHandler(async (req, res) => {
  const reason = reasonOf(req.body);
  const kind = String(req.body.kind || "").toUpperCase();
  const pattern = String(req.body.pattern || "").trim();
  if (!KINDS.includes(kind)) throw new ApiError(400, "Type must be PHRASE, DOMAIN or REGEX");
  if (pattern.length < 2 || pattern.length > 200) throw new ApiError(400, "Pattern must be 2 to 200 characters");
  if (!compileRule({ kind, pattern })) throw new ApiError(400, "This pattern is not valid");
  if (await OffPlatformRule.exists({ kind, pattern })) throw new ApiError(409, "This rule already exists");
  const rule = await OffPlatformRule.create({ kind, pattern, label: String(req.body.label || "").trim().slice(0, 80), createdBy: req.user._id, updatedBy: req.user._id });
  clearOffPlatformRuleCache();
  await audit(req, "OFF_PLATFORM_RULE_CREATED", rule, reason, null, view(rule));
  return sendResponse(res, 201, "Rule added", { rule: view(rule) });
});

export const updateOffPlatformRule = asyncHandler(async (req, res) => {
  const reason = reasonOf(req.body);
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, "Invalid rule ID");
  const rule = await OffPlatformRule.findById(req.params.id);
  if (!rule) throw new ApiError(404, "Rule not found");
  const before = view(rule);
  if (typeof req.body.active === "boolean") rule.active = req.body.active;
  if (typeof req.body.label === "string") rule.label = req.body.label.trim().slice(0, 80);
  rule.updatedBy = req.user._id;
  await rule.save();
  clearOffPlatformRuleCache();
  await audit(req, "OFF_PLATFORM_RULE_UPDATED", rule, reason, before, view(rule));
  return sendResponse(res, 200, "Rule updated", { rule: view(rule) });
});

export const testOffPlatformText = asyncHandler(async (req, res) => {
  const text = String(req.body.text || "").slice(0, 2000);
  const custom = await OffPlatformRule.find({ active: true }).lean();
  return sendResponse(res, 200, "Text checked", { matches: findOffPlatformMatches(text, [...BUILT_IN_RULES, ...custom]) });
});
