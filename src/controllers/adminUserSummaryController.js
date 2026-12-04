// B14: extra sections for the admin user record — content, and wallet & payouts for roles that may see money.
import { asyncHandler } from "../utils/asyncHandler.js";
import ApiError from "../utils/ApiError.js";
import { sendResponse } from "../utils/response.js";
import { DEFAULT_STARS_PER_USD } from "../services/starExchangeService.js";
import User from "../models/User.js";
import Publication from "../models/Publication.js";
import FeedPost from "../models/FeedPost.js";
import WallPost from "../models/WallPost.js";
import Story from "../models/Story.js";
import Wallet from "../models/Wallet.js";
import Payout from "../models/Payout.js";
import { effectiveAdminRole } from "../middleware/adminPermissionMiddleware.js";
import { permissionsForRole } from "../services/adminPermissionService.js";
import mongoose from "mongoose";

export function ageFromDateOfBirth(dateOfBirth, now = new Date()) {
  if (!dateOfBirth) return null;
  const dob = new Date(dateOfBirth);
  if (Number.isNaN(dob.getTime())) return null;
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const beforeBirthday = now.getUTCMonth() < dob.getUTCMonth() || (now.getUTCMonth() === dob.getUTCMonth() && now.getUTCDate() < dob.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age;
}

async function canSeeMoney(req) {
  const role = effectiveAdminRole(req.user);
  if (role === "MAIN_ADMIN") return true;
  return (await permissionsForRole(role)).includes("finance.view");
}

export const getAdminUserSummary = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(400, "Invalid user ID");
  const user = await User.findById(req.params.id).select("dateOfBirth role").lean();
  if (!user || user.role === "admin") throw new ApiError(404, "User not found");
  const now = new Date();

  const [publicationsByStatus, recentPublications, feedPosts, wallNotes, liveStories] = await Promise.all([
    Publication.aggregate([{ $match: { creator: user._id } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    Publication.find({ creator: user._id }).select("title kind status createdAt publishedAt").sort({ createdAt: -1 }).limit(10).lean(),
    FeedPost.countDocuments({ author: user._id }),
    WallPost.countDocuments({ creator: user._id, status: "PUBLISHED" }),
    Story.countDocuments({ creator: user._id, expiresAt: { $gt: now } }),
  ]);

  let money = null;
  if (await canSeeMoney(req)) {
    const [wallet, payouts] = await Promise.all([
      Wallet.findOne({ user: user._id }).select("purchasedBalance bonusBalance earnedBalance").lean(),
      Payout.find({ user: user._id }).select("status usdAmount starsAmount createdAt").sort({ createdAt: -1 }).limit(5).lean(),
    ]);
    money = {
      coins: Number(wallet?.purchasedBalance || 0) + Number(wallet?.bonusBalance || 0),
      earningsCoins: Number(wallet?.earnedBalance || 0),
      earningsUsd: Number(wallet?.earnedBalance || 0) / DEFAULT_STARS_PER_USD,
      recentPayouts: payouts,
    };
  }

  return sendResponse(res, 200, "Admin user summary fetched", {
    age: ageFromDateOfBirth(user.dateOfBirth, now),
    content: {
      publicationsByStatus: Object.fromEntries(publicationsByStatus.map((row) => [row._id, row.count])),
      recentPublications,
      feedPosts,
      wallNotes,
      liveStories,
    },
    money,
  });
});
