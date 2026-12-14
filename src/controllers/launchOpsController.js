import mongoose from "mongoose";
import AdminAuditEvent from "../models/AdminAuditEvent.js";
import ChildSafetyCase from "../models/ChildSafetyCase.js";
import DiscoverBoost from "../models/DiscoverBoost.js";
import Dream from "../models/Dream.js";
import FeedPost from "../models/FeedPost.js";
import GroupMessage from "../models/GroupMessage.js";
import LegalHold from "../models/LegalHold.js";
import Message from "../models/Message.js";
import MessageReport from "../models/MessageReport.js";
import MonitoringEvent from "../models/MonitoringEvent.js";
import Notification from "../models/Notification.js";
import OperationalAlert from "../models/OperationalAlert.js";
import Publication from "../models/Publication.js";
import PublicationReport from "../models/PublicationReport.js";
import Story from "../models/Story.js";
import SupportTicket from "../models/SupportTicket.js";
import User from "../models/User.js";
import ApiError from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendResponse } from "../utils/response.js";
import { effectiveAdminRole } from "../middleware/adminPermissionMiddleware.js";
import { clearDiscoverBoostCache } from "../services/discoverBoostService.js";
import { buySellRules, PROHIBITED_CATEGORIES, saveBuySellRules } from "../services/buySellRulesService.js";
import { buildMoneyOverview } from "../services/moneyOverviewService.js";

const DAY = 24 * 60 * 60 * 1000;
const DUBAI_OFFSET = 4 * 60 * 60 * 1000;
const clean = (value, max = 2000) => String(value || "").trim().slice(0, max);
const validId = (id, label = "ID") => { if (!mongoose.isValidObjectId(id)) throw new ApiError(400, `Invalid ${label}`); return id; };
const userFields = "name username email avatar accountType status creatorApprovalStatus";

async function audit(req, action, targetType, targetId, reason, before = null, after = null, metadata = {}) {
  return AdminAuditEvent.create({ actor: req.user._id, actorRole: effectiveAdminRole(req.user), action, targetType, targetId: String(targetId), reason: reason || action, before, after, metadata });
}

// =====================================================================
// B4 — Boost / Pin to Discover
// =====================================================================
async function resolveBoostTarget(targetType, rawTarget) {
  const target = clean(rawTarget, 120).replace(/^@/, "");
  if (targetType === "CREATOR") {
    const user = mongoose.isValidObjectId(target) ? await User.findById(target).select(userFields).lean() : await User.findOne({ username: target.toLowerCase() }).select(userFields).lean();
    if (!user) throw new ApiError(404, "Creator not found. Use their @username");
    return { targetId: user._id, creator: user._id, label: `@${user.username}` };
  }
  if (targetType === "WALL_NOTE") {
    const note = mongoose.isValidObjectId(target) ? await FeedPost.findOne({ _id: target, status: "published", deletedAt: null }).select("author text postType").lean() : null;
    if (!note) throw new ApiError(404, "Wall note not found");
    return { targetId: note._id, creator: note.author, label: `${note.postType ? `${note.postType}: ` : ""}${String(note.text || "").slice(0, 80)}` };
  }
  const publication = mongoose.isValidObjectId(target) ? await Publication.findById(target).select("creator kind title status").lean() : null;
  if (!publication) throw new ApiError(404, `${targetType === "WORLD" ? "World" : "Seen"} not found. Paste its ID from the admin page or link`);
  const isWorld = ["WORLD", "PREMIUM_WORLD"].includes(publication.kind);
  if ((targetType === "WORLD" && !isWorld) || (targetType === "SEEN" && publication.kind !== "SEEN")) throw new ApiError(400, `That ID is not a ${targetType === "WORLD" ? "World" : "Seen"}`);
  return { targetId: publication._id, creator: publication.creator, label: publication.title || publication.kind };
}

const serializeBoost = (boost, now = Date.now()) => ({
  id: boost._id, targetType: boost.targetType, targetId: boost.targetId, label: boost.label, weight: boost.weight, pinned: boost.pinned,
  startsAt: boost.startsAt, endsAt: boost.endsAt, note: boost.note,
  state: !boost.active ? "ENDED" : new Date(boost.endsAt).getTime() <= now ? "EXPIRED" : new Date(boost.startsAt).getTime() > now ? "SCHEDULED" : "LIVE",
  creator: boost.creator?._id ? { id: boost.creator._id, name: boost.creator.name, username: boost.creator.username, avatar: boost.creator.avatar } : { id: boost.creator },
  createdBy: boost.createdBy?._id ? { id: boost.createdBy._id, name: boost.createdBy.name } : null,
  createdAt: boost.createdAt, endedAt: boost.endedAt,
});

export const listDiscoverBoosts = asyncHandler(async (req, res) => {
  const filter = req.query.state === "all" ? {} : { active: true, endsAt: { $gt: new Date() } };
  const items = await DiscoverBoost.find(filter).populate("creator", "name username avatar").populate("createdBy", "name").sort({ pinned: -1, endsAt: 1 }).limit(200).lean();
  return sendResponse(res, 200, "Boosts fetched", { items: items.map((item) => serializeBoost(item)) });
});

export const createDiscoverBoost = asyncHandler(async (req, res) => {
  const targetType = clean(req.body.targetType, 20).toUpperCase();
  if (!["CREATOR", "WORLD", "SEEN", "WALL_NOTE"].includes(targetType)) throw new ApiError(400, "Choose creator, World, Seen or Wall note");
  const days = Math.min(90, Math.max(1, Math.floor(Number(req.body.days) || 7)));
  const weight = Math.min(10, Math.max(1, Math.floor(Number(req.body.weight) || 3)));
  const pinned = req.body.pinned === true || req.body.pinned === "true";
  const note = clean(req.body.note, 500);
  const resolved = await resolveBoostTarget(targetType, req.body.target);
  const startsAt = new Date();
  const boost = await DiscoverBoost.create({ ...resolved, targetType, weight, pinned, note, startsAt, endsAt: new Date(startsAt.getTime() + days * DAY), createdBy: req.user._id });
  clearDiscoverBoostCache();
  await audit(req, pinned ? "DISCOVER_PIN_CREATED" : "DISCOVER_BOOST_CREATED", "DISCOVER_BOOST", boost._id, note || `${pinned ? "Pinned" : "Boosted"} ${resolved.label} for ${days} days`, null, { targetType, targetId: String(resolved.targetId), weight, pinned, days });
  await boost.populate([{ path: "creator", select: "name username avatar" }, { path: "createdBy", select: "name" }]);
  return sendResponse(res, 201, pinned ? "Pinned to Discover" : "Boost started", { boost: serializeBoost(boost.toObject()) });
});

// Picker for the Boost form: search by name / @username / title / note text instead of pasting IDs.
export const searchBoostTargets = asyncHandler(async (req, res) => {
  const type = clean(req.query.type, 20).toUpperCase();
  const q = clean(req.query.q, 80);
  if (q.length < 2) return sendResponse(res, 200, "Type at least 2 letters", { items: [] });
  const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  let items = [];
  if (type === "CREATOR") {
    const users = await User.find({ role: { $ne: "admin" }, status: "active", $or: [{ name: pattern }, { username: pattern }] }).select("name username avatar creatorApprovalStatus").sort({ creatorApprovalStatus: 1 }).limit(10).lean();
    items = users.map((user) => ({ id: String(user._id), title: user.name || user.username, subtitle: `@${user.username}${user.creatorApprovalStatus === "approved" ? " · creator" : ""}`, image: user.avatar || "" }));
  } else if (type === "WORLD" || type === "SEEN") {
    const kinds = type === "WORLD" ? ["WORLD", "PREMIUM_WORLD"] : ["SEEN"];
    const owners = await User.find({ $or: [{ name: pattern }, { username: pattern }] }).select("_id").limit(20).lean();
    const pubs = await Publication.find({ kind: { $in: kinds }, status: "PUBLISHED", $or: [{ title: pattern }, { creator: { $in: owners.map((o) => o._id) } }] }).select("title kind creator coverMedia publishedAt").populate("creator", "username").sort({ publishedAt: -1 }).limit(10).lean();
    items = pubs.map((pub) => ({ id: String(pub._id), title: pub.title || (type === "WORLD" ? "Untitled World" : "Seen"), subtitle: `@${pub.creator?.username || ""}${pub.publishedAt ? ` · ${new Date(pub.publishedAt).toISOString().slice(0, 10)}` : ""}`, image: pub.coverMedia?.url || "" }));
  } else if (type === "WALL_NOTE") {
    const owners = await User.find({ $or: [{ name: pattern }, { username: pattern }] }).select("_id").limit(20).lean();
    const notes = await FeedPost.find({ status: "published", deletedAt: null, visibility: "public", $or: [{ text: pattern }, { author: { $in: owners.map((o) => o._id) } }] }).select("text postType author createdAt").populate("author", "username").sort({ createdAt: -1 }).limit(10).lean();
    items = notes.map((note) => ({ id: String(note._id), title: String(note.text || "").slice(0, 90) || "(no text)", subtitle: `@${note.author?.username || ""}${note.postType ? ` · ${note.postType}` : ""} · ${new Date(note.createdAt).toISOString().slice(0, 10)}` }));
  }
  return sendResponse(res, 200, "Results", { items });
});

export const endDiscoverBoost = asyncHandler(async (req, res) => {
  const boost = await DiscoverBoost.findOneAndUpdate({ _id: validId(req.params.id, "boost ID"), active: true }, { $set: { active: false, endedBy: req.user._id, endedAt: new Date() } }, { new: true });
  if (!boost) throw new ApiError(404, "Active boost not found");
  clearDiscoverBoostCache();
  await audit(req, "DISCOVER_BOOST_ENDED", "DISCOVER_BOOST", boost._id, clean(req.body?.reason, 500) || "Ended early", { active: true }, { active: false });
  return sendResponse(res, 200, "Boost ended", { boost: serializeBoost(boost.toObject()) });
});

// =====================================================================
// B23 — Dream review
// =====================================================================
const serializeDreamForReview = (dream) => ({
  id: dream._id, emoji: dream.emoji, title: dream.title, reason: dream.reason, photo: dream.photo?.url ? { url: dream.photo.url } : null,
  goalStars: dream.goalStars, receivedStars: dream.receivedStars, supporterCount: dream.supporterCount, status: dream.status,
  reviewStatus: dream.reviewStatus || "APPROVED", reviewNote: dream.reviewNote, reviewedAt: dream.reviewedAt,
  reports: (dream.reports || []).map((item) => ({ user: item.user?._id ? { id: item.user._id, name: item.user.name, username: item.user.username } : { id: item.user }, reason: item.reason, createdAt: item.createdAt })),
  creator: dream.creator?._id ? { id: dream.creator._id, name: dream.creator.name, username: dream.creator.username, avatar: dream.creator.avatar } : { id: dream.creator },
  createdAt: dream.createdAt, updatedAt: dream.updatedAt,
});

export const listDreamsForReview = asyncHandler(async (req, res) => {
  const state = clean(req.query.state, 20).toUpperCase();
  const filter = state === "ALL" ? {} : ["PENDING", "PAUSED", "REJECTED", "APPROVED"].includes(state) ? (state === "APPROVED" ? { $or: [{ reviewStatus: "APPROVED" }, { reviewStatus: { $exists: false } }] } : { reviewStatus: state }) : { reviewStatus: { $in: ["PENDING", "PAUSED"] } };
  const [items, pending, paused] = await Promise.all([
    Dream.find({ ...filter, status: { $ne: "REMOVED" } }).populate("creator", "name username avatar").populate("reports.user", "name username").sort({ updatedAt: 1 }).limit(100).lean(),
    Dream.countDocuments({ reviewStatus: "PENDING", status: "ACTIVE" }),
    Dream.countDocuments({ reviewStatus: "PAUSED", status: "ACTIVE" }),
  ]);
  return sendResponse(res, 200, "Dreams fetched", { items: items.map(serializeDreamForReview), counts: { pending, paused } });
});

export const reviewDream = asyncHandler(async (req, res) => {
  const decision = clean(req.body.decision, 20).toUpperCase();
  const map = { APPROVE: "APPROVED", REJECT: "REJECTED", PAUSE: "PAUSED" };
  if (!map[decision]) throw new ApiError(400, "Choose approve, pause or reject");
  const note = clean(req.body.note, 500);
  if (decision === "REJECT" && note.length < 3) throw new ApiError(400, "Tell the creator why (shown to them)");
  const dream = await Dream.findById(validId(req.params.id, "Dream ID"));
  if (!dream) throw new ApiError(404, "Dream not found");
  const before = { reviewStatus: dream.reviewStatus || "APPROVED" };
  dream.reviewStatus = map[decision];
  dream.reviewNote = note;
  dream.reviewedAt = new Date();
  dream.reviewedBy = req.user._id;
  if (decision === "APPROVE") dream.reports = [];
  await dream.save();
  const messages = {
    APPROVE: ["Your Dream is live", "Gifts are now open on your Dream."],
    REJECT: ["Your Dream needs changes", note],
    PAUSE: ["Gifts on your Dream are paused", note || "We're taking a closer look. You'll hear from us soon."],
  };
  await Notification.create({ metadata: { actionUrl: "/profile/dream" }, user: dream.creator, type: "dream_review", title: messages[decision][0], message: messages[decision][1], severity: decision === "APPROVE" ? "info" : "warning", dedupeKey: `dream-review:${dream._id}:${dream.reviewedAt.getTime()}` });
  await audit(req, `DREAM_${map[decision]}`, "DREAM", dream._id, note || `Dream ${map[decision].toLowerCase()}`, before, { reviewStatus: dream.reviewStatus }, { creatorId: String(dream.creator) });
  await dream.populate([{ path: "creator", select: "name username avatar" }]);
  return sendResponse(res, 200, `Dream ${map[decision].toLowerCase()}`, { dream: serializeDreamForReview(dream.toObject()) });
});

// =====================================================================
// A8 — Child-safety procedure
// =====================================================================
async function findAnyReport(model, id) {
  validId(id, "report ID");
  if (model === "MessageReport") return MessageReport.findById(id);
  if (model === "PublicationReport") return PublicationReport.findById(id);
  throw new ApiError(400, "Invalid report type");
}

function reportContent(report, model) {
  if (model === "PublicationReport") return { type: "PUBLICATION", id: report.publication };
  for (const [field, type] of [["feedPost", "FEED_POST"], ["story", "STORY"], ["message", "MESSAGE"], ["groupMessage", "GROUP_MESSAGE"], ["publication", "PUBLICATION"], ["profileMedia", "PROFILE_MEDIA"]]) if (report[field]) return { type, id: report[field] };
  return { type: report.scope || "ACCOUNT", id: null };
}

// Hide, never delete: the evidence must stay for the authorities.
async function hideReportedContent(report, model) {
  const now = new Date();
  if (model === "PublicationReport" && report.publication) return Publication.updateOne({ _id: report.publication }, { $set: { status: "ARCHIVED", archivedAt: now } });
  if (report.feedPost) await FeedPost.updateOne({ _id: report.feedPost }, { $set: { moderationHiddenAt: now, visibility: "private" } });
  if (report.publication) await Publication.updateOne({ _id: report.publication }, { $set: { status: "ARCHIVED", archivedAt: now } });
  if (report.story) await Story.updateOne({ _id: report.story }, { $set: { audience: "only_me" } });
  if (report.message) await Message.updateOne({ _id: report.message }, { $set: { deletedAt: now } });
  if (report.groupMessage) await GroupMessage.updateOne({ _id: report.groupMessage }, { $set: { deletedAt: now } });
  if (report.scope === "PROFILE" && report.reportedUser) await User.updateOne({ _id: report.reportedUser }, { $set: { profileModerationHiddenAt: now } });
  return null;
}

export const markChildSafety = asyncHandler(async (req, res) => {
  const { model, id } = req.params;
  const note = clean(req.body.note, 2000);
  if (note.length < 3) throw new ApiError(400, "Add a short note for the Main Admin");
  const report = await findAnyReport(model, id);
  if (!report) throw new ApiError(404, "Report not found");
  if (await ChildSafetyCase.exists({ report: report._id })) throw new ApiError(409, "This report is already a child-safety case");
  const userId = report.reportedUser || report.creator || null;
  const content = reportContent(report, model);
  const reason = `Child-safety case (report ${report._id}): ${note}`;

  await hideReportedContent(report, model);
  const holds = await LegalHold.insertMany([
    { targetType: "REPORT", targetId: String(report._id), reason, placedBy: req.user._id },
    ...(userId ? [{ targetType: "USER", targetId: String(userId), reason, placedBy: req.user._id }] : []),
    ...(content.id ? [{ targetType: "CONTENT", targetId: String(content.id), reason, placedBy: req.user._id }] : []),
  ]);
  if (userId) {
    const current = await User.findById(userId).select("authVersion status").lean();
    await User.updateOne({ _id: userId }, { $set: { status: "suspended", authVersion: Number(current?.authVersion || 0) + 1 } });
    req.app.get("io")?.in(`user:${userId}`).disconnectSockets(true);
  }
  report.status = "REVIEWING";
  report.reviewingAt ||= new Date();
  report.reviewedBy = req.user._id;
  report.priority = "URGENT";
  report.priorityRank = 3;
  report.dueAt = new Date(Date.now() + 60 * 60 * 1000);
  await report.save();
  const safetyCase = await ChildSafetyCase.create({ reportModel: model, report: report._id, reportedUser: userId, contentId: content.id ? String(content.id) : "", scope: content.type, note, markedBy: req.user._id, legalHolds: holds.map((hold) => hold._id) });

  const mainAdmins = await User.find({ role: "admin", status: "active", $or: [{ adminRole: "MAIN_ADMIN" }, { adminRole: { $exists: false } }, { adminRole: null }] }).select("_id").lean();
  if (mainAdmins.length) await Notification.insertMany(mainAdmins.map((admin) => ({ user: admin._id, type: "child_safety_escalation", title: "Child-safety case needs the Main Admin", message: `${note}\n\nContent hidden, deletion hold placed, account locked. Decide the authority report in Admin → Child safety.`, severity: "critical", dedupeKey: `child-safety:${safetyCase._id}:${admin._id}` })), { ordered: false }).catch(() => {});
  await audit(req, "CHILD_SAFETY_MARKED", "REPORT", report._id, note, null, { caseId: String(safetyCase._id), userLocked: Boolean(userId), holds: holds.length }, { reportModel: model, userId: userId ? String(userId) : null });
  return sendResponse(res, 201, "Child-safety steps applied and escalated to the Main Admin", { case: safetyCase });
});

export const listChildSafetyCases = asyncHandler(async (req, res) => {
  const filter = req.query.state === "all" ? {} : { authorityStatus: "PENDING_LEGAL_ADVICE" };
  const items = await ChildSafetyCase.find(filter).populate("reportedUser", "name username status").populate("markedBy", "name").populate("authorityUpdatedBy", "name").sort({ createdAt: -1 }).limit(100).lean();
  return sendResponse(res, 200, "Child-safety cases fetched", { items });
});

export const updateChildSafetyAuthority = asyncHandler(async (req, res) => {
  const status = clean(req.body.authorityStatus, 40).toUpperCase();
  if (!["REPORTED", "NOT_REQUIRED", "PENDING_LEGAL_ADVICE"].includes(status)) throw new ApiError(400, "Choose reported, not required or pending legal advice");
  const reference = clean(req.body.reference, 200), note = clean(req.body.note, 2000);
  if (status === "REPORTED" && reference.length < 2) throw new ApiError(400, "Add the authority reference number");
  if (status === "NOT_REQUIRED" && note.length < 3) throw new ApiError(400, "Add the legal advice note");
  const safetyCase = await ChildSafetyCase.findById(validId(req.params.id, "case ID"));
  if (!safetyCase) throw new ApiError(404, "Case not found");
  const before = { authorityStatus: safetyCase.authorityStatus };
  Object.assign(safetyCase, { authorityStatus: status, authorityReference: reference, authorityNote: note, authorityUpdatedBy: req.user._id, authorityUpdatedAt: new Date() });
  await safetyCase.save();
  await audit(req, "CHILD_SAFETY_AUTHORITY_UPDATED", "CHILD_SAFETY_CASE", safetyCase._id, note || reference || status, before, { authorityStatus: status, reference });
  return sendResponse(res, 200, "Authority step updated", { case: safetyCase });
});

// =====================================================================
// B25 — Owner daily view (today vs average of the last 7 days, Dubai time)
// =====================================================================
const dubaiDayStart = (date = new Date()) => { const shifted = new Date(date.getTime() + DUBAI_OFFSET); shifted.setUTCHours(0, 0, 0, 0); return new Date(shifted.getTime() - DUBAI_OFFSET); };
const isoDay = (date) => date.toISOString().slice(0, 10);
const avg = (value) => Math.round((Number(value || 0) / 7) * 100) / 100;

async function countWindow(start, end) {
  const realUser = { accountType: { $nin: ["SEED", "TEST"] } };
  const [signUps, newSeens, reports, tickets, activeCreators] = await Promise.all([
    User.countDocuments({ ...realUser, role: { $ne: "admin" }, createdAt: { $gte: start, $lt: end } }),
    Publication.countDocuments({ kind: "SEEN", status: "PUBLISHED", publishedAt: { $gte: start, $lt: end } }),
    MessageReport.countDocuments({ createdAt: { $gte: start, $lt: end } }).then(async (count) => count + await PublicationReport.countDocuments({ createdAt: { $gte: start, $lt: end } })),
    SupportTicket.countDocuments({ createdAt: { $gte: start, $lt: end } }),
    User.countDocuments({ ...realUser, creatorApprovalStatus: "approved", lastSeenAt: { $gte: start, $lt: end } }),
  ]);
  return { signUps, newSeens, reports, supportTickets: tickets, activeCreators };
}

async function monitoringWindow(start, end) {
  const [requests, errors, speed] = await Promise.all([
    MonitoringEvent.countDocuments({ kind: "request", createdAt: { $gte: start, $lt: end } }),
    MonitoringEvent.countDocuments({ kind: "error", createdAt: { $gte: start, $lt: end } }),
    MonitoringEvent.aggregate([{ $match: { kind: { $in: ["screen", "request"] }, durationMs: { $gt: 0 }, createdAt: { $gte: start, $lt: end } } }, { $group: { _id: "$kind", avgMs: { $avg: "$durationMs" } } }]),
  ]);
  const byKind = Object.fromEntries(speed.map((row) => [row._id, Math.round(row.avgMs)]));
  return { errors, errorRate: requests ? Math.round((errors / requests) * 10000) / 100 : null, avgScreenMs: byKind.screen ?? null, avgApiMs: byKind.request ?? null };
}

export const getOwnerDailyView = asyncHandler(async (req, res) => {
  const todayStart = dubaiDayStart();
  const now = new Date();
  const weekStart = new Date(todayStart.getTime() - 7 * DAY);
  const [today, week, monitorToday, monitorWeek, openReports, overdueReports, openTickets, overdueTickets, alerts] = await Promise.all([
    countWindow(todayStart, now), countWindow(weekStart, todayStart),
    monitoringWindow(todayStart, now), monitoringWindow(weekStart, todayStart),
    Promise.all([MessageReport.countDocuments({ status: { $in: ["RECEIVED", "REVIEWING"] } }), PublicationReport.countDocuments({ status: { $in: ["RECEIVED", "REVIEWING"] } })]).then(([a, b]) => a + b),
    MessageReport.countDocuments({ status: { $in: ["RECEIVED", "REVIEWING"] }, dueAt: { $lt: now } }),
    SupportTicket.countDocuments({ status: { $ne: "SOLVED" } }),
    SupportTicket.countDocuments({ status: { $ne: "SOLVED" }, firstRepliedAt: null, firstReplyDueAt: { $lt: now } }),
    OperationalAlert.find({ createdAt: { $gte: weekStart } }).sort({ createdAt: -1 }).limit(10).lean(),
  ]);
  let money = null;
  try {
    const overview = await buildMoneyOverview({ from: isoDay(weekStart), to: isoDay(now), interval: "day" });
    const rows = overview.table || overview.rows || [];
    const todayKey = isoDay(now);
    const todayRow = rows.find((row) => row.period === todayKey) || {};
    const weekRows = rows.filter((row) => row.period !== todayKey);
    const weekSum = (key) => weekRows.reduce((sum, row) => sum + Number(row[key] || 0), 0);
    money = {
      salesTodayUsd: Number(todayRow.grossUsd || 0), salesAvgUsd: avg(weekSum("grossUsd")),
      owedToCreatorsUsd: overview.totals?.owedToCreatorsUsd ?? null,
      payoutsDueUsd: weekRows.concat([todayRow]).reduce((sum, row) => sum + Number(row.payoutsScheduledUsd || 0), 0),
      note: "Money rows use UTC days",
    };
  } catch (error) { money = { error: "Money overview unavailable" }; }
  const metric = (key, label) => ({ key, label, today: today[key], avg7: avg(week[key]) });
  return sendResponse(res, 200, "Owner daily view fetched", {
    generatedAt: now, timezone: "Asia/Dubai", todayStart,
    metrics: [metric("signUps", "Real sign-ups"), metric("activeCreators", "Active creators"), metric("newSeens", "New Seens"), metric("reports", "New reports"), metric("supportTickets", "New support requests")],
    queues: { openReports, overdueReports, openTickets, overdueTickets },
    money,
    app: { today: monitorToday, avg7: { errors: avg(monitorWeek.errors), errorRate: monitorWeek.errorRate, avgScreenMs: monitorWeek.avgScreenMs, avgApiMs: monitorWeek.avgApiMs } },
    alerts: alerts.map((item) => ({ id: item._id, type: item.type, status: item.status, message: item.message, createdAt: item.createdAt })),
  });
});

// =====================================================================
// B22 — Buy & Sell rules settings
// =====================================================================
export const getBuySellRules = asyncHandler(async (_req, res) => { const rules = await buySellRules(); return sendResponse(res, 200, "Buy & Sell rules fetched", { rules, prohibited: rules.categories, defaults: PROHIBITED_CATEGORIES }); });

export const updateBuySellRules = asyncHandler(async (req, res) => {
  const before = await buySellRules();
  const rules = await saveBuySellRules(req.body, req.user._id);
  await audit(req, "BUY_SELL_RULES_UPDATED", "PLATFORM_SETTING", "wall-buy-sell-rules", clean(req.body.reason, 500) || "Buy & Sell rules updated", before, rules);
  return sendResponse(res, 200, "Buy & Sell rules saved", { rules, prohibited: rules.categories, defaults: PROHIBITED_CATEGORIES });
});
