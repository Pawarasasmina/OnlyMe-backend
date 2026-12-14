import mongoose from "mongoose";

// B1: admin-managed blocklist entries for the off-platform payment filter.
// Built-in rules live in code (services/offPlatformFilterService.js); these add to them.
const schema = new mongoose.Schema({
  kind: { type: String, enum: ["PHRASE", "DOMAIN", "REGEX"], required: true },
  pattern: { type: String, required: true, trim: true, maxlength: 200 },
  label: { type: String, trim: true, default: "", maxlength: 80 },
  active: { type: Boolean, default: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true });

schema.index({ kind: 1, pattern: 1 }, { unique: true });

export default mongoose.model("OffPlatformRule", schema);
