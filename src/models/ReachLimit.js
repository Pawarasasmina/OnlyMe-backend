import mongoose from "mongoose";

// B2/B3: "Limit reach" — the account or item stays visible to followers (Friends feed, profile)
// but is kept out of recommendations, Discover, Wall discovery and search.
const schema = new mongoose.Schema({
  targetModel: { type: String, enum: ["User", "Publication", "FeedPost", "WallPost", "Story"], required: true },
  targetId: { type: mongoose.Schema.Types.ObjectId, required: true },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  source: { type: String, enum: ["MODERATOR", "NEW_CREATOR"], required: true, index: true },
  label: { type: String, maxlength: 200, default: "" },
  reason: { type: String, maxlength: 500, required: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true });
schema.index({ targetModel: 1, targetId: 1 }, { unique: true });
export default mongoose.model("ReachLimit", schema);
