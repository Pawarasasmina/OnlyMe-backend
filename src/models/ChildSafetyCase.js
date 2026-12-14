import mongoose from "mongoose";

// A8: one record per "Child safety" action, owned by the Main Admin until the authority step is closed.
const schema = new mongoose.Schema({
  reportModel: { type: String, enum: ["MessageReport", "PublicationReport"], required: true },
  report: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
  reportedUser: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
  contentId: { type: String, default: "" },
  scope: { type: String, default: "" },
  note: { type: String, trim: true, maxlength: 2000, default: "" },
  markedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  legalHolds: [{ type: mongoose.Schema.Types.ObjectId, ref: "LegalHold" }],
  authorityStatus: { type: String, enum: ["PENDING_LEGAL_ADVICE", "REPORTED", "NOT_REQUIRED"], default: "PENDING_LEGAL_ADVICE", index: true },
  authorityReference: { type: String, trim: true, maxlength: 200, default: "" },
  authorityNote: { type: String, trim: true, maxlength: 2000, default: "" },
  authorityUpdatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  authorityUpdatedAt: { type: Date, default: null },
}, { timestamps: true });

export default mongoose.model("ChildSafetyCase", schema);
