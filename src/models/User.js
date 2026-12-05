import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { ACCOUNT_TYPES, DEFAULT_ACCOUNT_TYPE } from "../constants/accountTypeConstants.js";
import { nextMemberNumber } from "../services/memberTicketService.js";
import { normalizeWallNeedHintIds, WALL_NEED_HINT_IDS } from "../constants/wallNeedHintConstants.js";

const userSchema = new mongoose.Schema(
  {
    wallHintDismissals: [{ type: String, enum: WALL_NEED_HINT_IDS }],
    wallViewPreference: { type: String, enum: ["feed", "grid"], default: "feed" },
    friendInviteRingEarnedAt: { type: Date, default: null },
    memberNumber: { type: Number, min: 1, immutable: true },
    showMemberNumber: { type: Boolean, default: true },
    profileAccountType: { type: String, enum: ["personal", "creator", "business"] },
    profileCategory: { type: String, maxlength: 40 },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    firstName: { type: String, trim: true, maxlength: 30, default: "" },
    lastName: { type: String, trim: true, maxlength: 30, default: "" },
    username: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
    },
    usernameChangedAt: { type: Date, default: null },
    usernameLocked: { type: Boolean, default: false, index: true },
    usernameLockedAt: { type: Date, default: null },
    usernameLockedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    usernameLockReason: { type: String, trim: true, maxlength: 1000, default: "" },
    usernameChangeRequired: { type: Boolean, default: false },
    email: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      lowercase: true,
      default: undefined,
    },
    googleId: { type: String, default: undefined, index: { unique: true, sparse: true } },
    phone: { type: String, trim: true, maxlength: 40, default: undefined, index: true },
    password: {
      type: String,
      required: true,
      minlength: 8,
      select: false,
    },
    passwordChangedAt: { type: Date, select: false },
    resetPasswordToken: { type: String, select: false, index: true },
    resetPasswordExpires: { type: Date, select: false },
    role: {
      type: String,
      enum: ["fan", "creator", "admin"],
      default: "fan",
    },
    adminRole: {
      type: String,
      enum: ["MAIN_ADMIN", "MODERATOR", "FINANCE"],
      default: undefined,
      index: true,
    },
    adminCreatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    adminTwoFactorEnabled: { type: Boolean, default: false },
    adminTwoFactorRequired: { type: Boolean, default: true },
    adminReadOnly: { type: Boolean, default: false },
    twoFactorEnabled: { type: Boolean, default: false },
    twoFactorSecret: { type: String, default: "", select: false },
    twoFactorPendingSecret: { type: String, default: "", select: false },
    twoFactorEnabledAt: { type: Date, default: null },
    accountType: {
      type: String,
      enum: ACCOUNT_TYPES,
      default: DEFAULT_ACCOUNT_TYPE,
      index: true,
      select: false,
    },
    profileType: {
      type: String,
      enum: ["personal", "creator", "business"],
      default: "personal",
      index: true,
    },
    unsafeRestrictedUntil: { type: Date, default: null },
    unsafeRestrictionLiftedAt: { type: Date, default: null },
    unsafeRestrictionReason: { type: String, default: "", maxlength: 1000 },
    dateOfBirth: { type: Date, default: null },
    preferredLanguage: {
      type: String,
      enum: ["en", "ar", "ru", "uk", "es", "pt", "fr", "de"],
      default: "en",
    },
    businessContact: {
      call: { type: String, trim: true, maxlength: 80, default: "" },
      directions: { type: String, trim: true, maxlength: 500, default: "" },
      website: { type: String, trim: true, maxlength: 500, default: "" },
    },
    businessContactButtons: [{ type: String, enum: ["call", "directions", "website"] }],
    businessContactButtonsConfigured: { type: Boolean, default: false },
    creatorApprovalStatus: {
      type: String,
      enum: ["pending", "approved", "rejected", "suspended", null],
      default: null,
    },
    avatar: {
      type: String,
      default: "",
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ["active", "suspended", "banned", "deactivated", "pending_deletion", "deleted"],
      default: "active",
    },
    deletionRequestedAt: { type: Date, default: null },
    deletionScheduledAt: { type: Date, default: null, index: true },
    deletionCompletedAt: { type: Date, default: null },
    deactivatedAt: { type: Date, default: null },
    authVersion: { type: Number, default: 0 },
    recommendationApprovedAt: { type: Date, default: null }, // B3: new-creator review passed
    monetization: {
      dateOfBirth: { type: Date, default: null },
      country: { type: String, trim: true, maxlength: 80, default: "" },
      termsAcceptedAt: { type: Date, default: null },
      termsVersion: { type: String, default: "" },
    },
    messagingRestrictedUntil: { type: Date, default: null },
    messagingRestrictionReason: { type: String, trim: true, maxlength: 1000, default: "" },
    messagingRestrictedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    loginRestrictedUntil: { type: Date, default: null, index: true },
    loginRestrictionReason: { type: String, trim: true, maxlength: 1000, default: "" },
    loginRestrictedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    postingRestrictedUntil: { type: Date, default: null, index: true },
    postingRestrictionReason: { type: String, trim: true, maxlength: 2000, default: "" },
    sellingRestrictedUntil: { type: Date, default: null, index: true },
    sellingRestrictionReason: { type: String, trim: true, maxlength: 2000, default: "" },
    profileModerationHiddenAt: { type: Date, default: null, index: true },
    shareCountingRestrictedAt: { type: Date, default: null, index: true },
    shareCountingRestrictionReason: { type: String, trim: true, maxlength: 120, default: "" },
    lastSeenAt: { type: Date, default: null },
    activity_status: { type: Boolean, default: true },
    read_receipts: { type: Boolean, default: true },
    presenceState: { type: new mongoose.Schema({
      foregroundAt: Date, lastActivityAt: Date, pausedAt: Date,
      offerAtSeen: { type: Boolean, default: false },
      revision: { type: Number, default: 0 },
    }, { _id: false }), default: () => ({}), select: false },
    pinnedMessageGroup: { type: mongoose.Schema.Types.ObjectId, ref: "GroupConversation", default: null },
    activeStatus: {
      emoji: { type: String, trim: true, maxlength: 8, default: "" },
      label: { type: String, trim: true, maxlength: 120, default: "" },
      presetKey: { type: String, trim: true, maxlength: 40, default: "" },
      isCustom: { type: Boolean, default: false },
      color: { type: String, trim: true, maxlength: 20, default: "" },
      startedAt: { type: Date, default: null },
      expiresAt: { type: Date, default: null, index: true },
      isActive: { type: Boolean, default: false },
    },
    onboarding: {
      version: { type: Number, default: 3 },
      status: { type: String, enum: ["not_started", "in_progress", "completed", "skipped"], default: "not_started" },
      currentStep: {
        type: String,
        enum: ["welcome", "interests", "account-type", "show-your-face", "fill-feed", "ticket", "complete", "completed", "instincts", "people", "light-your-world"],
        default: "welcome",
      },
      startedAt: { type: Date, default: null },
      welcomeCompleted: { type: Boolean, default: false },
      interestsCompleted: { type: Boolean, default: false },
      accountTypeCompleted: { type: Boolean, default: false },
      faceAsked: { type: Boolean, default: false },
      fillFeedCompleted: { type: Boolean, default: false },
      ticketViewed: { type: Boolean, default: false },
      instinctsCompleted: { type: Boolean, default: false },
      peopleCompleted: { type: Boolean, default: false },
      checklistAcknowledged: { type: Boolean, default: false },
      skippedSteps: [{ type: String, maxlength: 60 }],
      completedAt: { type: Date, default: null },
      skippedAt: { type: Date, default: null },
    },
    onboardingChecklist: {
      watchedIntro: { type: Boolean, default: false },
      openedOrbit: { type: Boolean, default: false },
      openedStudio: { type: Boolean, default: false },
      createdFirstPost: { type: Boolean, default: false },
      sharedFirstStory: { type: Boolean, default: false },
      createdFirstWorld: { type: Boolean, default: false },
      followedFirstPeople: { type: Boolean, default: false },
      reactedToStory: { type: Boolean, default: false },
      visitedWorld: { type: Boolean, default: false },
      completedProfile: { type: Boolean, default: false },
      dismissedAt: { type: Date, default: null },
      completedAt: { type: Date, default: null },
      rewardGrantedAt: { type: Date, default: null },
    },
  },
  {
    timestamps: true,
  }
);

userSchema.pre("validate", function normalizeLegacyWallHints(next) {
  if (this.isModified("wallHintDismissals") || this.wallHintDismissals?.length) {
    this.wallHintDismissals = normalizeWallNeedHintIds(this.wallHintDismissals);
  }
  next();
});

userSchema.index({ memberNumber: 1 }, { unique: true, sparse: true });

userSchema.pre("validate", async function assignMemberNumber() {
  if (this.isNew && !this.memberNumber) this.memberNumber = await nextMemberNumber();
});

userSchema.pre("save", async function hashPassword(next) {
  if (!this.isModified("password")) {
    next();
    return;
  }

  if (!this.isNew) {
    this.passwordChangedAt = new Date(Date.now() - 1000);
  }

  this.password = await bcrypt.hash(this.password, 10);
  next();
});

userSchema.methods.comparePassword = function comparePassword(password) {
  return bcrypt.compare(password, this.password);
};

userSchema.methods.passwordChangedAfter = function passwordChangedAfter(jwtIssuedAt) {
  if (!this.passwordChangedAt || !jwtIssuedAt) return false;
  return Math.floor(this.passwordChangedAt.getTime() / 1000) > jwtIssuedAt;
};

userSchema.index({ role: 1, status: 1, creatorApprovalStatus: 1 });
userSchema.index({ role: 1, adminRole: 1, status: 1 });
userSchema.index({ accountType: 1, status: 1 });
userSchema.index({ profileType: 1, status: 1 });
userSchema.index({ username: 1, status: 1 });
userSchema.index({ name: 1, status: 1 });
userSchema.index({ "activeStatus.isActive": 1, "activeStatus.expiresAt": 1, status: 1 });

const User = mongoose.model("User", userSchema);

export default User;
