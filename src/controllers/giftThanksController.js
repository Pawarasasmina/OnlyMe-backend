import mongoose from "mongoose";
import Notification from "../models/Notification.js";
import FanProfile from "../models/FanProfile.js";
import CreatorProfile from "../models/CreatorProfile.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendResponse } from "../utils/response.js";

function serializeThanks(notification) {
  const person = notification.actor;
  const actor = person?._id ? { id: String(person._id), name: person.name, displayName: person.name || person.username, username: person.username, avatar: person.avatar || "", avatarUrl: person.avatar || "" } : null;
  const route = actor?.username ? `/profile/${encodeURIComponent(actor.username)}` : null;
  return { id: `notification-${notification._id}`, type: "gift_thanks", direction: "received", filter: "support", filterKeys: ["support"], title: notification.title, description: notification.title, preview: notification.message || "", message: notification.message || "", createdAt: notification.createdAt, actor, relatedCreator: actor, actionPath: route, route, metadata: notification.metadata || {}, dedupeKey: notification.dedupeKey || null, read: Boolean(notification.readAt), acknowledged: Boolean(notification.acknowledgedAt || notification.readAt), canAcknowledge: true };
}

export const getGiftThanks = asyncHandler(async (req, res) => {
  const page = Math.min(1000000, Math.max(1, Math.floor(Number(req.query.page) || 1)));
  const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 30)));
  const [fan, creator] = await Promise.all([
    FanProfile.findOne({ user: req.user._id }).select("notificationPreferences").lean(),
    CreatorProfile.findOne({ user: req.user._id }).select("notificationPreferences").lean(),
  ]);
  const preferences = creator?.notificationPreferences || fan?.notificationPreferences || {};
  const hidden = preferences.inApp === false || preferences.gifts === false;
  const filter = { user: req.user._id, type: "gift_thanks" };
  const [notifications, total] = hidden ? [[], 0] : await Promise.all([
    Notification.find(filter).select("actor title message metadata dedupeKey createdAt readAt acknowledgedAt").sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate("actor", "name username avatar").lean(),
    Notification.countDocuments(filter),
  ]);
  const hasMore = page * limit < total;
  return sendResponse(res, 200, "Gift thanks fetched", { items: notifications.map(serializeThanks), total, pageInfo: { page, limit, hasMore, nextPage: hasMore ? page + 1 : null } });
});

export const acknowledgeGiftThanks = asyncHandler(async (req, res) => {
  const id = String(req.params.id || "").replace(/^notification-/, "");
  if (!mongoose.isValidObjectId(id)) return sendResponse(res, 404, "Gift thanks not found", { acknowledged: false });
  const acknowledgedAt = new Date();
  const notification = await Notification.findOneAndUpdate({ _id: id, user: req.user._id, type: "gift_thanks" }, { $set: { readAt: acknowledgedAt, acknowledgedAt } }, { new: true }).select("acknowledgedAt").lean();
  if (notification) req.app.get("io")?.to(`user:${req.user._id}`).emit("activity:updated");
  return sendResponse(res, notification ? 200 : 404, notification ? "Gift thanks acknowledged" : "Gift thanks not found", { acknowledged: Boolean(notification), acknowledgedAt: notification?.acknowledgedAt || null });
});
