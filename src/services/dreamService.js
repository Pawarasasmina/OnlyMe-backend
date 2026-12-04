import mongoose from "mongoose";
import Dream from "../models/Dream.js";
import DreamGift from "../models/DreamGift.js";
import Gift from "../models/Gift.js";
import Notification from "../models/Notification.js";
import User from "../models/User.js";
import ApiError from "../utils/ApiError.js";
import { executeFinancialCommand } from "./financialCommandService.js";
import { transferStars, safeWallet } from "./walletLedgerService.js";
import { fingerprint, idempotencyKey } from "../validators/financialValidator.js";
import { giftAllowedForRecipient, giftsForRecipient, giftAnimation, serializeGift } from "./giftPreferenceService.js";

export async function activeDreamGifts(recipientId) {
  return (await giftsForRecipient(recipientId)).map(serializeGift);
}

const clean = (value, max) => String(value || "").trim().slice(0, max);
// B23: gifts open only after review; a report pauses new gifts until a moderator looks at it.
export const DREAM_GIFT_BLOCKED_REVIEW = Object.freeze(["PENDING", "PAUSED", "REJECTED"]);
export const dreamAcceptsGifts = (dream) => Boolean(dream) && dream.status === "ACTIVE" && !DREAM_GIFT_BLOCKED_REVIEW.includes(dream.reviewStatus);
const serialize = (dream, supporters = [], cameTrueCount = 0) => dream ? ({ id: dream._id, emoji: dream.emoji, title: dream.title, reason: dream.reason, photo: dream.photo?.url ? { url: dream.photo.url } : null, goalStars: dream.goalStars, receivedStars: dream.receivedStars, supporterCount: dream.supporterCount, cameTrueCount, status: dream.status, reviewStatus: dream.reviewStatus || "APPROVED", completedAt: dream.completedAt, version: dream.version, creator: dream.creator?._id ? { id: dream.creator._id, name: dream.creator.name, username: dream.creator.username, avatar: dream.creator.avatar } : undefined, supporters }) : null;

export async function publicDream(username, viewerId) {
  const creator = await User.findOne({ username: String(username).toLowerCase(), role: { $in: ["fan", "creator"] }, $or: [{ creatorApprovalStatus: "approved" }, { profileType: { $in: ["creator", "business"] } }, { profileAccountType: { $in: ["creator", "business"] } }], status: "active" }).select("name username avatar").lean();
  if (!creator) throw new ApiError(404, "Creator not found");
  const [dream, cameTrueCount] = await Promise.all([
    Dream.findOne({ creator: creator._id, status: { $in: ["ACTIVE", "COMPLETED"] } }).sort({ status: 1, updatedAt: -1 }).populate("creator", "name username avatar").lean(),
    Dream.countDocuments({ creator: creator._id, status: "COMPLETED" }),
  ]);
  if (!dream) return null;
  const gifts = await DreamGift.find({ dream: dream._id, privateSupport: false }).sort({ createdAt: -1 }).limit(8).populate("supporter", "name username avatar").lean();
  const supporters = gifts.filter((gift) => gift.supporter).map((gift) => ({ name: gift.supporter.name, username: gift.supporter.username, avatar: gift.supporter.avatar, giftName: gift.giftName }));
  const [quietSupporters, namedSupporters] = await Promise.all([
    DreamGift.distinct("supporter", { dream: dream._id, privateSupport: true }),
    DreamGift.distinct("supporter", { dream: dream._id, privateSupport: false }),
  ]);
  const namedIds = new Set(namedSupporters.map(String));
  const supporterIds = new Set([...namedSupporters, ...quietSupporters].map(String));
  const uniqueSupporters = supporters.filter((person, index, all) => all.findIndex(other => other.username === person.username) === index);
  return { ...serialize(dream, uniqueSupporters, cameTrueCount), supporterCount: supporterIds.size, viewerHasSupported: Boolean(viewerId && supporterIds.has(String(viewerId))), quietSupporterCount: quietSupporters.filter(id => !namedIds.has(String(id))).length };
}

export async function saveDream(creatorId, payload) {
  const title = clean(payload.title, 40), reason = clean(payload.reason, 120), emoji = clean(payload.emoji, 16) || "✨";
  const goalStars = Number(payload.goalStars);
  if (!title || !reason) throw new ApiError(400, "Dream title and why it matters are required");
  if (![500, 900, 1500, 2500, 5000].includes(goalStars)) throw new ApiError(400, "Choose a supported Dream goal");
  const existing = await Dream.findOne({ creator: creatorId, status: "ACTIVE" });
  if (existing) {
    const version = Number(payload.version);
    const textChanged = existing.title !== title || existing.reason !== reason;
    const reviewReset = textChanged ? { reviewStatus: "PENDING", reviewedAt: null, reviewedBy: null } : {};
    const updated = await Dream.findOneAndUpdate({ _id: existing._id, creator: creatorId, status: "ACTIVE", version }, { $set: { title, reason, emoji, goalStars, ...reviewReset }, $inc: { version: 1 } }, { new: true, runValidators: true });
    if (!updated) throw new ApiError(409, "Dream changed while editing");
    return serialize(updated);
  }
  return serialize(await Dream.create({ creator: creatorId, title, reason, emoji, goalStars, reviewStatus: "PENDING" }));
}

export async function changeDreamStatus(creatorId, id, status, version) {
  if (!mongoose.isValidObjectId(id)) throw new ApiError(400, "Invalid Dream ID");
  const set = status === "COMPLETED" ? { status, completedAt: new Date() } : { status: "REMOVED", removedAt: new Date() };
  if (status === "COMPLETED") {
    const current = await Dream.findOne({ _id: id, creator: creatorId, status: "ACTIVE" }).select("photo").lean();
    if (current && !current.photo?.url) throw new ApiError(400, "Add a photo that shows your Dream came true first", "DREAM_PHOTO_REQUIRED");
  }
  const dream = await Dream.findOneAndUpdate({ _id: id, creator: creatorId, status: "ACTIVE", version: Number(version) }, { $set: set, $inc: { version: 1 } }, { new: true });
  if (!dream) throw new ApiError(409, "Active Dream not found or changed");
  return serialize(dream);
}

export async function sendDreamGift({ user, dreamId, giftKey, privateSupport, key }) {
  key = idempotencyKey(key);
  const gift = mongoose.isValidObjectId(giftKey) ? await Gift.findOne({ _id: giftKey, isActive: true }).lean() : null;
  if (!gift) throw new ApiError(400, "Choose a supported Dream gift");
  return executeFinancialCommand({ user: user._id, commandType: "SEND_DREAM_GIFT", idempotencyKey: key, requestFingerprint: fingerprint({ dreamId: String(dreamId), giftKey, privateSupport: Boolean(privateSupport) }) }, async (session, command) => {
    const dream = await Dream.findOne({ _id: dreamId, status: "ACTIVE" }).session(session);
    if (!dream) throw new ApiError(409, "This Dream is not accepting support");
    if (!dreamAcceptsGifts(dream)) throw new ApiError(409, "This Dream is being reviewed. Gifts open once it is approved", "DREAM_UNDER_REVIEW");
    if (String(dream.creator) === String(user._id)) throw new ApiError(409, "You cannot send a gift to your own Dream");
    if (!await giftAllowedForRecipient(dream.creator, gift._id, session)) throw new ApiError(409, "This creator is not accepting that gift");
    const wasSupporter = await DreamGift.exists({ dream: dream._id, supporter: user._id }).session(session);
    const recordId = new mongoose.Types.ObjectId();
    const moved = await transferStars({ fromUser: user._id, toUser: dream.creator, amount: gift.stars, debitType: "DREAM_GIFT_DEBIT", creditType: "DREAM_CREATOR_EARNING", referenceType: "DREAM_GIFT", referenceId: recordId, creator: dream.creator, command, idempotencyKey: key, metadata: { dreamId: String(dream._id), giftKey: String(gift._id), giftName: gift.name, giftImageUrl: gift.image.url, giftSource: "DREAM" } }, session);
    const [record] = await DreamGift.create([{ _id: recordId, dream: dream._id, supporter: user._id, creator: dream.creator, gift: gift._id, giftKey: String(gift._id), giftName: gift.name, giftImageUrl: gift.image.url, giftAnimation: giftAnimation(gift), starsAmount: gift.stars, privateSupport: Boolean(privateSupport), debitLedgerEntry: moved.debit.entry._id, creditLedgerEntry: moved.credit.entry._id, idempotencyKey: key }], { session });
    const updated = await Dream.findOneAndUpdate({ _id: dream._id, status: "ACTIVE" }, { $inc: { receivedStars: gift.stars, supporterCount: wasSupporter ? 0 : 1, version: 1 } }, { new: true, session });
    await Notification.create([{ user: dream.creator, type: "dream_gift", title: `${privateSupport ? "Someone" : user.name} sent ${gift.name} (✦${gift.stars}) toward your Dream`, dedupeKey: `dream-gift:${record._id}` }], { session });
    return { resultReference: record._id, gift: { id: gift._id, name: gift.name, stars: gift.stars, imageUrl: gift.image.url, displayScale: gift.displayScale, imagePositionX: gift.imagePositionX || 0, imagePositionY: gift.imagePositionY || 0, ...giftAnimation(gift) }, dream: serialize(updated), wallet: safeWallet(moved.debit.wallet, command.financialMode) };
  });
}

