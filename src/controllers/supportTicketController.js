import mongoose from "mongoose";
import SupportTicket, { FIRST_REPLY_TARGET_HOURS, SUPPORT_CATEGORIES, SUPPORT_STATUSES } from "../models/SupportTicket.js";
import Notification from "../models/Notification.js";
import User from "../models/User.js";
import AdminAuditEvent from "../models/AdminAuditEvent.js";
import ApiError from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendResponse } from "../utils/response.js";
import { effectiveAdminRole } from "../middleware/adminPermissionMiddleware.js";

// A16: support inbox. Users send requests from Settings → Report a problem;
// admins reply, set status (new / waiting / solved) and see the 24 h first-reply target.
const HOUR = 60 * 60 * 1000;
const MAX_OPEN_PER_USER = 5;
const clean = (value, max = 4000) => String(value || "").trim().slice(0, max);
const validId = (id) => { if (!mongoose.isValidObjectId(id)) throw new ApiError(400, "Invalid request ID"); return id; };
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const CATEGORY_ALIASES = Object.freeze({
  BUG: "PROBLEM", PROBLEM: "PROBLEM", REPORT_A_PROBLEM: "PROBLEM",
  PAYMENTS: "COINS_NOT_RECEIVED", COINS: "COINS_NOT_RECEIVED", COINS_NOT_RECEIVED: "COINS_NOT_RECEIVED",
  PAYOUT: "PAYOUT_QUESTION", PAYOUTS: "PAYOUT_QUESTION", PAYOUT_QUESTION: "PAYOUT_QUESTION",
  ACCOUNT: "HACKED_ACCOUNT", HACKED: "HACKED_ACCOUNT", HACKED_ACCOUNT: "HACKED_ACCOUNT",
  DATA: "DATA_REQUEST", DATA_REQUEST: "DATA_REQUEST", DATA_EXPORT: "DATA_REQUEST", DATA_DELETION: "DATA_REQUEST",
  SAFETY: "SAFETY", IDEA: "IDEA", OTHER: "OTHER",
});
export const normalizeSupportCategory = (value) => CATEGORY_ALIASES[String(value || "").trim().replace(/[\s/-]+/g, "_").toUpperCase()] || "OTHER";

const serializeForUser = (ticket) => ({
  id: ticket._id, category: ticket.category, subject: ticket.subject, status: ticket.status,
  createdAt: ticket.createdAt, lastActivityAt: ticket.lastActivityAt,
  messages: (ticket.messages || []).map((item) => ({ id: item._id, from: item.from, text: item.text, createdAt: item.createdAt })),
});

const serializeForAdmin = (ticket, now = Date.now()) => ({
  ...serializeForUser(ticket),
  user: ticket.user?._id ? { id: ticket.user._id, name: ticket.user.name, username: ticket.user.username, email: ticket.user.email, accountType: ticket.user.accountType, status: ticket.user.status } : { id: ticket.user },
  firstReplyDueAt: ticket.firstReplyDueAt,
  firstRepliedAt: ticket.firstRepliedAt,
  firstReplyOverdue: !ticket.firstRepliedAt && ticket.status !== "SOLVED" && new Date(ticket.firstReplyDueAt).getTime() < now,
  solvedAt: ticket.solvedAt,
  assignedTo: ticket.assignedTo?._id ? { id: ticket.assignedTo._id, name: ticket.assignedTo.name } : null,
  messages: (ticket.messages || []).map((item) => ({ id: item._id, from: item.from, text: item.text, createdAt: item.createdAt, author: item.author?._id ? { id: item.author._id, name: item.author.name } : item.author || null })),
});

async function audit(req, action, ticket, reason, before = null, after = null) {
  return AdminAuditEvent.create({ actor: req.user._id, actorRole: effectiveAdminRole(req.user), action, targetType: "SUPPORT_TICKET", targetId: String(ticket._id), reason: reason || action, before, after, metadata: { userId: String(ticket.user?._id || ticket.user) } });
}

// ----- User side -----
export const createSupportTicket = asyncHandler(async (req, res) => {
  const text = clean(req.body.text || req.body.details);
  if (text.length < 3) throw new ApiError(400, "Tell us what happened");
  const open = await SupportTicket.countDocuments({ user: req.user._id, status: { $ne: "SOLVED" } });
  if (open >= MAX_OPEN_PER_USER) throw new ApiError(429, "You already have several open requests. We'll reply to those first", "SUPPORT_TOO_MANY_OPEN");
  const category = normalizeSupportCategory(req.body.category);
  const now = new Date();
  const ticket = await SupportTicket.create({
    user: req.user._id, category, subject: clean(req.body.subject, 140) || category.replaceAll("_", " ").toLowerCase(),
    messages: [{ from: "USER", author: req.user._id, text, createdAt: now }],
    firstReplyDueAt: new Date(now.getTime() + FIRST_REPLY_TARGET_HOURS * HOUR), lastActivityAt: now,
  });
  return sendResponse(res, 201, "Thanks, we got it. We usually reply within 24 hours", { ticket: serializeForUser(ticket) });
});

export const listMySupportTickets = asyncHandler(async (req, res) => {
  const tickets = await SupportTicket.find({ user: req.user._id }).sort({ lastActivityAt: -1 }).limit(30).lean();
  return sendResponse(res, 200, "Support requests fetched", { tickets: tickets.map(serializeForUser) });
});

export const replyToMySupportTicket = asyncHandler(async (req, res) => {
  const text = clean(req.body.text);
  if (text.length < 1) throw new ApiError(400, "Write a message");
  const ticket = await SupportTicket.findOne({ _id: validId(req.params.id), user: req.user._id });
  if (!ticket) throw new ApiError(404, "Request not found");
  ticket.messages.push({ from: "USER", author: req.user._id, text });
  ticket.status = "NEW";
  ticket.solvedAt = null;
  ticket.lastActivityAt = new Date();
  await ticket.save();
  return sendResponse(res, 200, "Message sent", { ticket: serializeForUser(ticket) });
});

// ----- Admin side -----
export const listSupportTickets = asyncHandler(async (req, res) => {
  const filter = {};
  const status = clean(req.query.status, 20).toUpperCase();
  if (SUPPORT_STATUSES.includes(status)) filter.status = status;
  else if (status !== "ALL") filter.status = { $ne: "SOLVED" };
  const category = clean(req.query.category, 40).toUpperCase();
  if (SUPPORT_CATEGORIES.includes(category)) filter.category = category;
  if (req.query.user && mongoose.isValidObjectId(req.query.user)) filter.user = req.query.user;
  const q = clean(req.query.q, 80);
  if (q) {
    const pattern = new RegExp(escapeRegex(q), "i");
    const users = await User.find({ $or: [{ name: pattern }, { username: pattern }, { email: pattern }] }).select("_id").limit(50).lean();
    filter.$or = [{ subject: pattern }, { "messages.text": pattern }, { user: { $in: users.map((user) => user._id) } }];
  }
  if (req.query.overdue === "true") Object.assign(filter, { firstRepliedAt: null, firstReplyDueAt: { $lt: new Date() }, status: { $ne: "SOLVED" } });
  const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 25));
  const [items, total, counts, overdue] = await Promise.all([
    SupportTicket.find(filter).populate("user", "name username email accountType status").populate("assignedTo", "name").sort({ status: 1, firstReplyDueAt: 1, lastActivityAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    SupportTicket.countDocuments(filter),
    SupportTicket.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    SupportTicket.countDocuments({ firstRepliedAt: null, firstReplyDueAt: { $lt: new Date() }, status: { $ne: "SOLVED" } }),
  ]);
  const byStatus = Object.fromEntries(SUPPORT_STATUSES.map((key) => [key, counts.find((row) => row._id === key)?.count || 0]));
  return sendResponse(res, 200, "Support inbox fetched", { items: items.map((item) => serializeForAdmin(item)), counts: { ...byStatus, overdue }, categories: SUPPORT_CATEGORIES, statuses: SUPPORT_STATUSES, targetHours: FIRST_REPLY_TARGET_HOURS, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
});

export const getSupportTicket = asyncHandler(async (req, res) => {
  const ticket = await SupportTicket.findById(validId(req.params.id)).populate("user", "name username email accountType status").populate("assignedTo", "name").populate("messages.author", "name").lean();
  if (!ticket) throw new ApiError(404, "Request not found");
  return sendResponse(res, 200, "Support request fetched", { ticket: serializeForAdmin(ticket) });
});

export const replySupportTicket = asyncHandler(async (req, res) => {
  const text = clean(req.body.text);
  if (text.length < 2) throw new ApiError(400, "Write a reply");
  const status = SUPPORT_STATUSES.includes(clean(req.body.status, 20).toUpperCase()) ? clean(req.body.status, 20).toUpperCase() : "WAITING";
  const ticket = await SupportTicket.findById(validId(req.params.id));
  if (!ticket) throw new ApiError(404, "Request not found");
  const before = { status: ticket.status };
  const now = new Date();
  ticket.messages.push({ from: "ADMIN", author: req.user._id, text, createdAt: now });
  ticket.firstRepliedAt ||= now;
  ticket.status = status;
  ticket.solvedAt = status === "SOLVED" ? now : null;
  ticket.assignedTo ||= req.user._id;
  ticket.lastActivityAt = now;
  await ticket.save();
  const statusText = { WAITING: "We replied — tap to answer", SOLVED: "Marked as solved — tap to reply if you still need help", NEW: "We replied" }[status];
  await Notification.create({ user: ticket.user, type: "support_reply", title: `@seen support: ${statusText}`, message: text.slice(0, 2000), dedupeKey: `support-reply:${ticket._id}:${ticket.messages.length}`, metadata: { actionUrl: `/settings/support/report?ticket=${ticket._id}`, ticketId: String(ticket._id), status } });
  await audit(req, "SUPPORT_TICKET_REPLIED", ticket, "Replied to support request", before, { status });
  await ticket.populate([{ path: "user", select: "name username email accountType status" }, { path: "assignedTo", select: "name" }, { path: "messages.author", select: "name" }]);
  return sendResponse(res, 200, "Reply sent", { ticket: serializeForAdmin(ticket.toObject()) });
});

export const setSupportTicketStatus = asyncHandler(async (req, res) => {
  const status = clean(req.body.status, 20).toUpperCase();
  if (!SUPPORT_STATUSES.includes(status)) throw new ApiError(400, "Choose new, waiting or solved");
  const ticket = await SupportTicket.findById(validId(req.params.id));
  if (!ticket) throw new ApiError(404, "Request not found");
  const before = { status: ticket.status };
  ticket.status = status;
  ticket.solvedAt = status === "SOLVED" ? new Date() : null;
  ticket.lastActivityAt = new Date();
  await ticket.save();
  await audit(req, "SUPPORT_TICKET_STATUS", ticket, `Status set to ${status}`, before, { status });
  return sendResponse(res, 200, "Status updated", { ticket: { id: ticket._id, status: ticket.status } });
});
