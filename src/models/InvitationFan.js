import mongoose from "mongoose";
import { REFERRAL_SOURCES } from '../utils/referralSources.js';

const schema = new mongoose.Schema({
  inviter: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  fan: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  number: { type: Number, required: true },
  type: { type: String, enum: ["friend", "creator"], default: "friend" },
  source: { type: String, enum: REFERRAL_SOURCES, default: 'other' },
}, { timestamps: true });
schema.index({ inviter: 1, fan: 1 }, { unique: true });
schema.index({ inviter: 1, number: 1 }, { unique: true });
export default mongoose.model("InvitationFan", schema);
