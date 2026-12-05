// B2/B3: admin "Limit reach" and the new-creator review queue.
import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import ApiError from "../utils/ApiError.js";
import { sendResponse } from "../utils/response.js";
import ReachLimit from "../models/ReachLimit.js";
import User from "../models/User.js";
import Publication from "../models/Publication.js";
import FeedPost from "../models/FeedPost.js";
import WallPost from "../models/WallPost.js";
import Story from "../models/Story.js";
import AdminAuditEvent from "../models/AdminAuditEvent.js";
import { effectiveAdminRole } from "../middleware/adminPermissionMiddleware.js";

const MODELS = { User, Publication, FeedPost, WallPost, Story };
const reasonOf = (body) => {
  const reason = String(body?.reason || "").trim();
  if (reason.length < 3 || reason.length > 500) throw new ApiError(400, "A reason between 3 and 500 characters is required");
  return reason;
};
const audit = (req, action, targetType, targetId, reason, before = null, after = null) => AdminAuditEvent.create({ actor: req.user._id, actorRole: effectiveAdminRole(req.user), action, targetType, targetId: String(targetId), reason, before, after });
const ownerOf = (model, doc) => (model === "User" ? doc._id : doc.creator || doc.author || doc.user || null);
const labelOf = (doc) => String(doc.name || doc.username || doc.title || doc.text || doc.caption || doc._id).slice(0, 200);

export const listReachLimits = asyncHandler(async (req, res) => {
  const filter = {};
  if (["MODERATOR", "NEW_CREATOR"].includes(req.query.source)) filter.source = req.query.source;
  if (req.query.targetModel && req.query.targetId && mongoose.isValidObjectId(req.query.targetId)) Object.assign(filter, { targetModel: req.query.targetModel, targetId: req.query.targetId });
  const items = await ReachLimit.find(filter).sort({ createdAt: -1 }).limit(500).populate("owner", "name username avatar").lean();
  return sendResponse(res, 200, "Reach limits fetched", { items });
});

export const setReachLimit = asyncHandler(async (req, res) => {
  const reason = reasonOf(req.body);
  const { targetModel, targetId } = req.body;
  const Model = MODELS[targetModel];
  if (!Model || !mongoose.isValidObjectId(targetId)) throw new ApiError(400, "Choose a valid account or item");
  const target = await Model.findById(targetId).lean();
  if (!target) throw new ApiError(404, "Account or item not found");
  if (targetModel === "User" && target.role === "admin") throw new ApiError(400, "Staff accounts cannot be limited");
  const filter = { targetModel, targetId };
  const before = await ReachLimit.findOne(filter).lean();
  if (req.body.limited) {
    await ReachLimit.findOneAndUpdate(filter, { $set: { source: "MODERATOR", reason, label: labelOf(target), owner: ownerOf(targetModel, target), createdBy: req.user._id } }, { upsert: true });
    await audit(req, "REACH_LIMITED", targetModel, targetId, reason, before, { limited: true });
  } else {
    await ReachLimit.deleteOne(filter);
    await audit(req, before?.source === "NEW_CREATOR" ? "NEW_CREATOR_POST_APPROVED" : "REACH_RESTORED", targetModel, targetId, reason, before, { limited: false });
  }
  return sendResponse(res, 200, req.body.limited ? "Reach limited" : "Reach restored", { limited: Boolean(req.body.limited) });
});

export const approveNewCreator = asyncHandler(async (req, res) => {
  const reason = reasonOf(req.body);
  if (!mongoose.isValidObjectId(req.params.userId)) throw new ApiError(400, "Invalid user ID");
  const user = await User.findById(req.params.userId);
  if (!user || user.role === "admin") throw new ApiError(404, "User not found");
  user.recommendationApprovedAt = new Date();
  await user.save();
  const removed = await ReachLimit.deleteMany({ owner: user._id, source: "NEW_CREATOR" });
  await audit(req, "NEW_CREATOR_APPROVED", "USER", user._id, reason, null, { recommendationApprovedAt: user.recommendationApprovedAt, postsReleased: removed.deletedCount });
  return sendResponse(res, 200, "Creator approved for recommendations", { postsReleased: removed.deletedCount });
});
