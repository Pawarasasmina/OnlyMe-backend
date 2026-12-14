import mongoose from "mongoose";

// B4: lift a launch creator, World or Seen in Discover for N days, or pin a creator to the top.
const schema = new mongoose.Schema({
  targetType: { type: String, enum: ["CREATOR", "WORLD", "SEEN", "WALL_NOTE"], required: true },
  targetId: { type: mongoose.Schema.Types.ObjectId, required: true },
  creator: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  label: { type: String, trim: true, maxlength: 140, default: "" },
  weight: { type: Number, min: 1, max: 10, default: 3 },
  pinned: { type: Boolean, default: false },
  startsAt: { type: Date, default: Date.now },
  endsAt: { type: Date, required: true, index: true },
  note: { type: String, trim: true, maxlength: 500, default: "" },
  active: { type: Boolean, default: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  endedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  endedAt: { type: Date, default: null },
}, { timestamps: true });

schema.index({ active: 1, endsAt: 1 });
export default mongoose.model("DiscoverBoost", schema);
