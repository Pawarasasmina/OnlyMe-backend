import { normalizeMeetupPolicy, refreshUnsafeAccountRestriction } from "../services/unsafeReportService.js";
import mongoose from "mongoose";
import PlatformSetting from "./PlatformSetting.js";
import { freezeMessageEvidence, isMessageEvidenceScope } from "../services/messageEvidenceService.js";
import { REPORT_REASONS, URGENT_REPORT_REASONS } from "../constants/reportConstants.js";

const messageReportSchema = new mongoose.Schema({
  reporter: { type: mongoose.Schema.Types.ObjectId, ref: "User", required() { const source = this.source || this.getUpdate?.()?.$setOnInsert?.source || this.getUpdate?.()?.$set?.source; return !["UPLOAD_SCAN", "AUTOMATED_DUPLICATE", "AUTOMATED_FILTER"].includes(source); }, default: null, index: true },
  reportedUser: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  scope: { type: String, enum: ["MESSAGE", "GROUP_MESSAGE", "CONVERSATION", "FEED_POST", "COMMENT", "PROFILE", "PROFILE_MEDIA", "SEEN", "CHAPTER", "WORLD", "STORY", "GIFT", "DIRECT_ACCESS"], required: true },
  message: { type: mongoose.Schema.Types.ObjectId, ref: "Message", default: null },
  groupMessage: { type: mongoose.Schema.Types.ObjectId, ref: "GroupMessage", default: null },
  chatGift: { type: mongoose.Schema.Types.ObjectId, ref: "ChatGift", default: null },
  dreamGift: { type: mongoose.Schema.Types.ObjectId, ref: "DreamGift", default: null },
  feedPost: { type: mongoose.Schema.Types.ObjectId, ref: "FeedPost", default: null },
  publication: { type: mongoose.Schema.Types.ObjectId, ref: "Publication", default: null },
  profileMedia: { type: mongoose.Schema.Types.ObjectId, ref: "ProfileMedia", default: null },
  story: { type: mongoose.Schema.Types.ObjectId, ref: "Story", default: null },
  commentId: { type: mongoose.Schema.Types.ObjectId, default: null },
  chapterId: { type: String, trim: true, default: null },
  directAccessWindow: { type: mongoose.Schema.Types.ObjectId, ref: "DAWindow", default: null },
  reason: {
    type: String,
    enum: REPORT_REASONS,
    required: true,
  },
  details: { type: String, trim: true, maxlength: 1000, default: "" },
  snapshot: { type: mongoose.Schema.Types.Mixed, required: true, select: false, immutable: true },
  status: { type: String, enum: ["RECEIVED", "REVIEWING", "RESOLVED", "CLOSED"], default: "RECEIVED", index: true },
  source: { type: String, enum: ["USER_REPORT", "UPLOAD_SCAN", "DIRECT_ACCESS_DISPUTE", "AUTOMATED_DUPLICATE", "AUTOMATED_FILTER"], default: "USER_REPORT", index: true },
  qualifiesForWallAutoHide: { type: Boolean, default: false },
  priority: { type: String, enum: ["URGENT", "STANDARD"], default: "STANDARD", index: true },
  priorityRank: { type: Number, default: 1, index: true },
  dueAt: { type: Date, default: null, index: true },
  autoHiddenAt: { type: Date, default: null },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  reviewingAt: { type: Date, default: null },
  resolvedAt: { type: Date, default: null },
  resolution: {
    falseReport: { type: Boolean, default: false },
    action: { type: String, enum: ["NO_ACTION", "HIDDEN", "REMOVED", "WARNING", "POSTING_RESTRICTED", "SELLING_RESTRICTED", "MESSAGING_RESTRICTED", "ACCOUNT_RESTRICTED", "SUSPENDED", "BANNED", "RESTRICTION_LIFTED"], default: null },
    note: { type: String, trim: true, maxlength: 2000, default: "" },
    restrictionUntil: { type: Date, default: null },
    restrictionLiftedAt: { type: Date, default: null },
    restrictionLiftedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    restrictionLiftNote: { type: String, trim: true, maxlength: 2000, default: "" },
    strike: { type: mongoose.Schema.Types.ObjectId, ref: "ModerationStrike", default: null },
    strikeNumber: { type: Number, default: null },
    automaticConsequence: { type: String, default: "" },
  },
}, { timestamps: true });

messageReportSchema.index(
  { reporter: 1, message: 1 },
  { unique: true, partialFilterExpression: { scope: "MESSAGE" } },
);
messageReportSchema.index({ status: 1, createdAt: 1 });
messageReportSchema.pre("validate", async function freezeEvidence() {
  if (!this.isNew || !this.snapshot || !isMessageEvidenceScope(this.scope) || this.$locals.evidenceCaptured) return;
  this.snapshot = await freezeMessageEvidence(this.snapshot, this._id);
  this.$locals.evidenceCaptured = true;
});
messageReportSchema.index({ status: 1, priorityRank: -1, dueAt: 1, createdAt: 1 });
messageReportSchema.pre("validate", async function applySla() {
  if (!this.isNew) return;
  this.$locals.wasNew = true;
  const urgent = URGENT_REPORT_REASONS.has(this.reason);
  const settings = await PlatformSetting.findOne({ key: "moderation-policy" }).select("value").lean();
  const urgentHours = Math.min(24, Math.max(1, Number(settings?.value?.urgentHours) || 4));
  const standardHours = Math.min(168, Math.max(1, Number(settings?.value?.standardHours) || 24));
  this.priority = urgent ? "URGENT" : "STANDARD";
  this.priorityRank = urgent ? 2 : 1;
  this.dueAt = new Date(Date.now() + (this.reason === "UNSAFE_MEETUP" ? normalizeMeetupPolicy(settings?.value).unsafeUrgentHours : urgent ? urgentHours : standardHours) * 60 * 60 * 1000);
  this.$locals.autoHide = (settings?.value?.autoHideCategories || ["CHILD_SAFETY", "SELF_HARM", "DEFAMATION"]).includes(this.reason);
});
messageReportSchema.post("save", async function autoHideUrgent(doc) {
  // Wall user reports use the three-qualified-report policy. Urgent reports
  // retain their priority/SLA and scans retain their separate safety handling.
  if (doc.scope === "FEED_POST" && doc.source === "USER_REPORT") return;
  if (!doc.$locals.wasNew || !doc.$locals.autoHide || doc.autoHiddenAt) return;
  if (doc.feedPost && doc.scope === "FEED_POST") { const { default: FeedPost } = await import("./FeedPost.js"); await FeedPost.updateOne({ _id: doc.feedPost }, { $set: { moderationHiddenAt: new Date() } }); }
  if (doc.publication && doc.scope !== "COMMENT") { const { default: Publication } = await import("./Publication.js"); await Publication.updateOne({ _id: doc.publication }, { $set: { status: "ARCHIVED", archivedAt: new Date() } }); }
  if (doc.story) { const { default: Story } = await import("./Story.js"); await Story.updateOne({ _id: doc.story }, { $set: { audience: "only_me" } }); }
  if (doc.message) { const { default: Message } = await import("./Message.js"); await Message.updateOne({ _id: doc.message }, { $set: { deletedAt: new Date() } }); }
  if (doc.groupMessage) { const { default: GroupMessage } = await import("./GroupMessage.js"); await GroupMessage.updateOne({ _id: doc.groupMessage }, { $set: { deletedAt: new Date() } }); }
  if (doc.scope === "COMMENT" && doc.publication && doc.commentId) {
    const { removeSeenCommentThread } = await import("../services/seenCommentService.js");
    await removeSeenCommentThread(doc.publication, doc.commentId);
  }
  if (doc.commentId && doc.feedPost) { const { default: FeedPost } = await import("./FeedPost.js"); await FeedPost.updateOne({ _id: doc.feedPost, "comments._id": doc.commentId }, { $set: { "comments.$.deletedAt": new Date() } }); }
  if (doc.scope === "PROFILE" && doc.reportedUser) { const { default: User } = await import("./User.js"); await User.updateOne({ _id: doc.reportedUser }, { $set: { profileModerationHiddenAt: new Date() } }); }
  await mongoose.model("MessageReport").updateOne({ _id: doc._id }, { $set: { autoHiddenAt: new Date() } });
});
messageReportSchema.post("save", function alertModerators(doc) {
  if (!doc.$locals.wasNew) return;
  void import("../services/moderationAlertService.js").then(({ processNewModerationAlert }) => processNewModerationAlert(doc.toObject(), "MessageReport")).catch((error) => console.error("Immediate moderation alert failed", error));
});
messageReportSchema.post("save", async function syncSeriousPayoutHold(doc) {
  const { syncSeriousCasePayoutHoldForReport } = await import("../services/moderationEnforcementService.js");
  await syncSeriousCasePayoutHoldForReport(doc, "MessageReport");
});
messageReportSchema.post("save", async function updateWallReportState(doc) {
  if (doc.scope !== "FEED_POST") return;
  const { applyWallReportOutcome } = await import("../services/wallReportService.js");
  await applyWallReportOutcome(doc);
  if (doc.reason === "UNSAFE_MEETUP") await refreshUnsafeAccountRestriction(doc.reportedUser);
});
messageReportSchema.index({ scope: 1, reportedUser: 1, status: 1, feedPost: 1 });
messageReportSchema.index({ scope: 1, reporter: 1, status: 1, "resolution.falseReport": 1 });
messageReportSchema.index({ reporter: 1, groupMessage: 1 }, { unique: true, partialFilterExpression: { scope: "GROUP_MESSAGE" } });
messageReportSchema.index({ reporter: 1, feedPost: 1 }, { unique: true, partialFilterExpression: { scope: "FEED_POST" } });
messageReportSchema.index({ reporter: 1, commentId: 1 }, { unique: true, partialFilterExpression: { scope: "COMMENT" } });
messageReportSchema.index({ reporter: 1, publication: 1, chapterId: 1 }, { unique: true, partialFilterExpression: { scope: "CHAPTER" } });
messageReportSchema.index({ reporter: 1, directAccessWindow: 1 }, { unique: true, partialFilterExpression: { scope: "DIRECT_ACCESS" } });
messageReportSchema.index({ reporter: 1, reportedUser: 1, scope: 1 }, { unique: true, partialFilterExpression: { scope: "PROFILE" } });
messageReportSchema.index({ reporter: 1, profileMedia: 1 }, { unique: true, partialFilterExpression: { scope: "PROFILE_MEDIA" } });
messageReportSchema.index({ reporter: 1, publication: 1 }, { unique: true, partialFilterExpression: { scope: "SEEN" } });
messageReportSchema.index({ reporter: 1, publication: 1 }, { unique: true, partialFilterExpression: { scope: "WORLD" }, name: "reporter_publication_world_unique" });
messageReportSchema.index({ reporter: 1, story: 1 }, { unique: true, partialFilterExpression: { scope: "STORY" } });
messageReportSchema.index({ reporter: 1, chatGift: 1 }, { unique: true, partialFilterExpression: { scope: "GIFT", chatGift: { $type: "objectId" } } });
messageReportSchema.index({ reporter: 1, dreamGift: 1 }, { unique: true, partialFilterExpression: { scope: "GIFT", dreamGift: { $type: "objectId" } } });

export default mongoose.model("MessageReport", messageReportSchema);
