import MessageReport from "../models/MessageReport.js";
import { REPORT_REASONS } from "../constants/reportConstants.js";
import { requireCountryFeature, requireMonetization } from "../services/monetizationService.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendResponse } from "../utils/response.js";
import { activeDreamGifts, changeDreamStatus, dreamAcceptsGifts, publicDream, saveDream, sendDreamGift } from "../services/dreamService.js";
import Dream from "../models/Dream.js";
import ApiError from "../utils/ApiError.js";
import { deleteAsset, storeFile } from "../services/storageService.js";

export const getDream = asyncHandler(async (req, res) => {
  const dream = await publicDream(req.params.username, req.user?._id);
  let acceptingGifts = dreamAcceptsGifts(dream); // B23: closed while under review or paused
  if (acceptingGifts) {
    try { await requireMonetization(dream.creator.id, "dream"); }
    catch (error) {
      if (error.code !== "MONETIZATION_NOT_ELIGIBLE") throw error;
      acceptingGifts = false;
    }
  }
  return sendResponse(res, 200, "Dream fetched", { dream: dream ? { ...dream, acceptingGifts } : null, gifts: dream ? await activeDreamGifts(dream.creator.id) : [] });
});
export const upsertMine = asyncHandler(async (req, res) => sendResponse(res, 200, "Dream saved", { dream: await saveDream(req.user._id, req.body) }));
export const completeMine = asyncHandler(async (req, res) => sendResponse(res, 200, "Dream completed", { dream: await changeDreamStatus(req.user._id, req.params.id, "COMPLETED", req.body.version) }));
export const removeMine = asyncHandler(async (req, res) => sendResponse(res, 200, "Dream removed", { dream: await changeDreamStatus(req.user._id, req.params.id, "REMOVED", req.body.version) }));
export const giftDream = asyncHandler(async (req, res) => { await requireCountryFeature(req.user._id, "gifts"); return sendResponse(res, 201, "Dream gift sent", await sendDreamGift({ user: req.user, dreamId: req.params.id, giftKey: req.body.giftKey, privateSupport: req.body.privateSupport, key: req.body.idempotencyKey })); });
export const uploadMinePhoto = asyncHandler(async (req, res) => {
  if (!req.file) throw new ApiError(400, "Choose a Dream photo");
  const dream = await Dream.findOne({ _id: req.params.id, creator: req.user._id, status: "ACTIVE" });
  if (!dream) throw new ApiError(404, "Active Dream not found");
  const previous = dream.photo?.assetId ? (dream.photo.toObject?.() || dream.photo) : null;
  const stored = await storeFile(req.file, { folder: `atseen/dreams/${req.user._id}`, resourceType: "image" });
  dream.photo = { assetId: stored.id, url: stored.url, resourceType: stored.resourceType || "image" };
  await dream.save();
  if (previous?.assetId) await deleteAsset(previous.assetId, previous.resourceType || "image").catch(() => {});
  return sendResponse(res, 200, "Dream photo saved", { photo: { url: dream.photo.url } });
});
export const removeMinePhoto = asyncHandler(async (req, res) => {
  const dream = await Dream.findOne({ _id: req.params.id, creator: req.user._id, status: "ACTIVE" });
  if (!dream) throw new ApiError(404, "Active Dream not found");
  const previous = dream.photo?.assetId ? (dream.photo.toObject?.() || dream.photo) : null;
  dream.photo = undefined;
  await dream.save();
  if (previous?.assetId) await deleteAsset(previous.assetId, previous.resourceType || "image").catch(() => {});
  return sendResponse(res, 200, "Dream photo removed", { photo: null });
});

export const reportDream = asyncHandler(async (req, res) => {
  const dream = await Dream.findOne({ _id: req.params.id, status: { $in: ["ACTIVE", "COMPLETED"] } }).lean();
  if (!dream) throw new ApiError(404, "Dream not found");
  if (String(dream.creator) === String(req.user._id)) throw new ApiError(400, "You cannot report your own Dream");
  if (!REPORT_REASONS.includes(req.body.reason)) throw new ApiError(400, "Select a valid report reason");
  const existing = await MessageReport.findOne({ reporter: req.user._id, reportedUser: dream.creator, scope: "PROFILE", "snapshot.dreamId": String(dream._id) });
  if (existing) return sendResponse(res, 200, "Dream report received", { reportId: String(existing._id), status: existing.status });
  const report = await MessageReport.create({ reporter: req.user._id, reportedUser: dream.creator, scope: "PROFILE", reason: req.body.reason, details: "Reported Dream: " + dream.title, snapshot: { frozenAt: new Date(), dreamId: String(dream._id), title: dream.title, reason: dream.reason, photo: dream.photo, userId: String(dream.creator) } });
  // B23: a report pauses new gifts until a moderator decides in Admin → Dream review.
  if (dream.status === "ACTIVE" && dream.reviewStatus !== "REJECTED") await Dream.updateOne({ _id: dream._id }, { $set: { reviewStatus: "PAUSED" }, $push: { reports: { user: req.user._id, reason: req.body.reason } } });
  return sendResponse(res, 201, "Dream report received", { reportId: String(report._id), status: report.status });
});
