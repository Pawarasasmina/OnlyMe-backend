import mongoose from "mongoose";

// A16: one admin queue for user requests (report a problem, coins, payouts, hacked account, data requests).
export const SUPPORT_CATEGORIES = Object.freeze(["PROBLEM", "COINS_NOT_RECEIVED", "PAYOUT_QUESTION", "HACKED_ACCOUNT", "DATA_REQUEST", "SAFETY", "IDEA", "OTHER"]);
export const SUPPORT_STATUSES = Object.freeze(["NEW", "WAITING", "SOLVED"]);
export const FIRST_REPLY_TARGET_HOURS = 24;

const messageSchema = new mongoose.Schema({
  from: { type: String, enum: ["USER", "ADMIN"], required: true },
  author: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  text: { type: String, trim: true, required: true, maxlength: 4000 },
  createdAt: { type: Date, default: Date.now },
}, { _id: true });

const schema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  category: { type: String, enum: SUPPORT_CATEGORIES, default: "PROBLEM", index: true },
  subject: { type: String, trim: true, maxlength: 140, default: "" },
  status: { type: String, enum: SUPPORT_STATUSES, default: "NEW", index: true },
  messages: { type: [messageSchema], default: [] },
  screenshot: { assetId: String, url: String },
  firstReplyDueAt: { type: Date, required: true, index: true },
  firstRepliedAt: { type: Date, default: null },
  assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  solvedAt: { type: Date, default: null },
  lastActivityAt: { type: Date, default: Date.now, index: true },
}, { timestamps: true });

schema.index({ status: 1, firstReplyDueAt: 1 });
export default mongoose.model("SupportTicket", schema);
