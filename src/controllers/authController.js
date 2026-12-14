import { createMobileOAuthCode, consumeMobileOAuthCode } from '../services/mobileGoogleService.js';
import SavedLogin from '../models/SavedLogin.js';
import { assertSavedLoginUser, createSavedLogin, savedLoginHash, savedLoginToken } from '../services/savedLoginService.js';
import { assertAccountAge } from "../utils/accountAge.js";
import { serializeProfileStatus } from "../services/statusService.js";
import mongoose from "mongoose";
import User from "../models/User.js";
import { profileAccountType } from "../constants/profileCategoryConstants.js";
import AdminProfile from "../models/AdminProfile.js";
import CreatorProfile from "../models/CreatorProfile.js";
import FanProfile from "../models/FanProfile.js";
import ApiError from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendResponse } from "../utils/response.js";
import { validateLoginPayload, validateRegisterPayload } from "../validators/authValidator.js";
import { issueAuthTokens } from "../services/tokenService.js";
import { sendPasswordResetEmail, sendWelcomeEmail } from "../services/emailService.js";
import { recordAnalyticsEvent, readAnalyticsSessionId } from "../services/analyticsEventService.js";
import { env } from "../config/env.js";
import jwt from "jsonwebtoken";
import { attributeReferral, resolveReferral } from "../services/referralService.js";
import { nextMemberNumber } from "../services/memberTicketService.js";
import { accountOwnershipSummary, canRestoreAccount, changeAccountOwnership } from "../services/accountOwnershipService.js";
import AdminLoginEvent from "../models/AdminLoginEvent.js";
import { verifyTotp } from "../utils/totp.js";
import crypto from "node:crypto";
import { usernameConflict } from "../services/usernameProtectionService.js";

void mongoose;

const refreshCookieOptions = {
  httpOnly: true,
  // Production commonly uses separate Vercel and Render sites. Browsers only
  // send cross-site cookies when SameSite=None is paired with Secure.
  sameSite: env.nodeEnv === "production" ? "none" : "lax",
  secure: env.nodeEnv === "production",
  path: "/api/auth",
  maxAge: 30 * 24 * 60 * 60 * 1000,
};
const accessCookieOptions = {
  httpOnly: true,
  sameSite: env.nodeEnv === "production" ? "none" : "lax",
  secure: env.nodeEnv === "production",
  path: "/",
  maxAge: 15 * 60 * 1000,
};

function setAuthCookies(res, tokens) {
  res.cookie("accessToken", tokens.accessToken, accessCookieOptions);
  res.cookie("refreshToken", tokens.refreshToken, refreshCookieOptions);
}

function clearAuthCookies(res) {
  res.clearCookie("accessToken", accessCookieOptions);
  res.clearCookie("refreshToken", refreshCookieOptions);
}

function sanitizeUser(user) {
  const effectiveRole = user.role === "admin" ? "admin" : user.creatorApprovalStatus === "approved" ? "creator" : "fan";
  return {
    id: user._id,
    name: user.name,
    firstName: user.firstName || user.name?.trim().split(/\s+/)[0] || "",
    lastName: user.lastName || user.name?.trim().split(/\s+/).slice(1).join(" ") || "",
    username: user.username,
    memberNumber: user.memberNumber,
    showMemberNumber: user.showMemberNumber !== false,
    profileAccountType: profileAccountType(user),
    profileCategory: user.profileCategory,
    email: user.email,
    role: effectiveRole,
    adminRole: effectiveRole === "admin" ? (user.adminRole || "MAIN_ADMIN") : null,
    adminTwoFactorEnabled: effectiveRole === "admin" ? Boolean(user.adminTwoFactorEnabled) : null,
    adminTwoFactorRequired: effectiveRole === "admin" ? user.adminTwoFactorRequired !== false : null,
    adminReadOnly: effectiveRole === "admin" ? Boolean(user.adminReadOnly) : null,
    twoFactorEnabled: effectiveRole === "admin" ? Boolean(user.adminTwoFactorEnabled) : Boolean(user.twoFactorEnabled),
    profileType: user.profileType || (effectiveRole === "creator" ? "creator" : "personal"),
    accountRole: user.role === "admin" ? "admin" : "fan",
    creatorApprovalStatus: user.creatorApprovalStatus,
    avatar: user.avatar,
    isVerified: user.isVerified,
    status: user.status,
    activeStatus: serializeProfileStatus(user.activeStatus),
    activity_status: user.activity_status !== false,
    read_receipts: user.read_receipts !== false,
    onboarding: user.onboarding,
    onboardingChecklist: user.onboardingChecklist,
    dateOfBirth: user.dateOfBirth,
    preferredLanguage: user.preferredLanguage || "en",
    businessContact: user.businessContact || {},
    businessContactButtons: user.businessContactButtons || [],
    businessContactButtonsConfigured: Boolean(user.businessContactButtonsConfigured),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

async function createRoleProfile(user) {
  if (user.role === "creator") {
    await CreatorProfile.create({ user: user._id, verificationStatus: "pending" });
  }

  if (user.role === "fan") {
    await FanProfile.create({ user: user._id });
  }

  if (user.role === "admin") {
    await AdminProfile.create({ user: user._id });
  }
}

async function recordAuthAnalytics(req, user, eventType) {
  const sessionId = readAnalyticsSessionId(req);
  if (!sessionId) return;
  await recordAnalyticsEvent({ eventType: "SESSION_STARTED", req, sessionId, source: "unknown", userId: user._id });
  await recordAnalyticsEvent({ eventType, req, sessionId, source: "unknown", userId: user._id });
}

async function findLoginUser(identifier) {
  const normalized = identifier.toLowerCase().replace(/^@/u, "");
  const digits = identifier.replace(/\D/g, "");
  const phoneCandidates = digits.length >= 7 ? [...new Set([identifier.trim(), digits, `+${digits}`])] : [];
  const direct = await User.findOne({ $or: [{ email: normalized }, { username: normalized }, ...phoneCandidates.map(value => ({ phone: value }))] }).select("+password");
  if (direct || !phoneCandidates.length) return direct;

  // Older accounts kept phone numbers on their role profile. Support those
  // records while new/updated accounts also mirror the normalized login phone.
  const matches = await Promise.all([AdminProfile, CreatorProfile, FanProfile].map(Model => Model.find({ phoneNumber: { $in: phoneCandidates } }).select("user").lean()));
  const userIds = [...new Set(matches.flat().map(match => String(match.user)).filter(Boolean))];
  if (userIds.length !== 1) return null;
  return User.findById(userIds[0]).select("+password");
}

export const register = asyncHandler(async (req, res) => {
  const { name, firstName, lastName, username, email, phone, password, dateOfBirth } = validateRegisterPayload(req.body);

  if (req.body.referralCode) await resolveReferral(req.body.referralCode);

  const [existingUser, usernamePolicyConflict] = await Promise.all([
    User.findOne({ $or: [{ username }, ...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])] }),
    usernameConflict(username),
  ]);
  if (usernamePolicyConflict || existingUser?.username === username) throw new ApiError(409, usernamePolicyConflict && !["ACTIVE", "TEMPORARY"].includes(usernamePolicyConflict.type) ? "This username is protected" : "This username is already taken");
  if (email && existingUser?.email === email) throw new ApiError(409, "This email is already registered");
  if (phone && existingUser?.phone === phone) throw new ApiError(409, "This phone number is already registered");

  const userData = {
    name,
    firstName,
    lastName,
    username,
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
    password,
    dateOfBirth,
    monetization: { dateOfBirth },
    preferredLanguage: ["en", "ar", "ru", "uk", "es", "pt", "fr", "de"].includes(req.body.preferredLanguage) ? req.body.preferredLanguage : "en",
    profileType: "personal",
    role: "fan",
    creatorApprovalStatus: null,
    accountType: "REAL", // B15: public sign-ups are real users; SEED/TEST only via staff or scripts
  };

  let user;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      user = await User.create({ ...userData, memberNumber: await nextMemberNumber() });
      break;
    } catch (error) {
      const duplicateMemberNumber = error?.code === 11000 && (error?.keyPattern?.memberNumber || error?.keyValue?.memberNumber);
      if (duplicateMemberNumber && attempt < 2) continue;
      if (error?.code === 11000 && (error?.keyPattern?.email || error?.keyPattern?.username || error?.keyPattern?.phone || error?.keyValue?.email || error?.keyValue?.username || error?.keyValue?.phone)) {
        if (error?.keyPattern?.email || error?.keyValue?.email) throw new ApiError(409, "This email is already registered");
        if (error?.keyPattern?.phone || error?.keyValue?.phone) throw new ApiError(409, "This phone number is already registered");
        throw new ApiError(409, "This username is already taken");
      }
      throw error;
    }
  }
  if (!user) throw new ApiError(503, "Could not reserve a member number. Please try again.");
  await createRoleProfile(user);
  await attributeReferral({ code: req.body.referralCode, invitee: user, shareIdentity: req.body.referralShareIdentity !== false, sessionId: readAnalyticsSessionId(req) });

  // Email is a post-registration side effect: a provider outage must never
  // roll back an account that was created successfully.
  if (user.email) sendWelcomeEmail(user).catch((error) => console.error("Welcome email delivery failed", { userId: String(user._id), error: error.message }));

  const tokens = issueAuthTokens(user);
  setAuthCookies(res, tokens);
  await recordAuthAnalytics(req, user, "LOGIN");
  return sendResponse(res, 201, "Registration successful", {
    user: sanitizeUser(user),
    ...(req.get("X-OnlyMe-Client") === "mobile" ? { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken } : {}),
  });
});
export const login = asyncHandler(async (req, res) => {
  const { identifier, password } = validateLoginPayload(req.body);
  const user = await findLoginUser(identifier);

  if (!user || !(await user.comparePassword(password))) {
    throw new ApiError(401, "Invalid username, email, phone or password");
  }

  assertAccountAge(user);
  if (user.unsafeRestrictedUntil > new Date()) throw new ApiError(403, "Account temporarily restricted after repeated unsafe meet-up reports. Contact hello@atseen.com for review.", "MEETUP_SAFETY_RESTRICTED");
  if (user.role === "admin" && user.adminTwoFactorEnabled) {
    const profile = await AdminProfile.findOne({ user: user._id }).select("+twoFactorSecret");
    if (!profile?.twoFactorSecret || !verifyTotp(profile.twoFactorSecret, req.body.twoFactorCode)) throw new ApiError(401, "Enter the current six-digit authenticator code", "ADMIN_2FA_REQUIRED");
  }
  if (user.role !== "admin" && user.twoFactorEnabled) {
    const securedUser = await User.findById(user._id).select("+twoFactorSecret");
    if (!securedUser?.twoFactorSecret || !verifyTotp(securedUser.twoFactorSecret, req.body.twoFactorCode)) throw new ApiError(401, "Enter the current six-digit authenticator code", "TWO_FACTOR_REQUIRED");
  }

  if (canRestoreAccount(user)) {
    const restored = await User.findOneAndUpdate({ _id: user._id, status: user.status, ...(user.status === "pending_deletion" ? { deletionScheduledAt: { $gt: new Date() } } : {}) }, { $set: { status: "active", deactivatedAt: null, deletionRequestedAt: null, deletionScheduledAt: null } }, { new: true });
    if (restored) Object.assign(user, { status: restored.status, deactivatedAt: null, deletionRequestedAt: null, deletionScheduledAt: null });
  }
  if (user.status !== "active") {
    throw new ApiError(403, "This account is suspended");
  }
  if (user.loginRestrictedUntil && user.loginRestrictedUntil > new Date()) {
    throw new ApiError(403, `Account access is restricted until ${user.loginRestrictedUntil.toISOString()}`);
  }

  if (user.role === "admin") {
    await AdminProfile.findOneAndUpdate(
      { user: user._id },
      { $set: { lastLoginAt: new Date() }, $setOnInsert: { user: user._id } },
      { upsert: true }
    );
    const ua = String(req.get("User-Agent") || "").toLowerCase();
    const deviceType = /ipad|tablet/.test(ua) ? "tablet" : /mobile|iphone|android/.test(ua) ? "mobile" : ua ? "desktop" : "unknown";
    await AdminLoginEvent.create({ user: user._id, outcome: "SUCCESS", ip: String(req.ip || "").slice(0, 100), userAgent: String(req.get("User-Agent") || "").slice(0, 500), deviceType });
  }
  if (user.role !== "admin") {
    const ua = String(req.get("User-Agent") || "").toLowerCase();
    const deviceType = /ipad|tablet/.test(ua) ? "tablet" : /mobile|iphone|android/.test(ua) ? "mobile" : ua ? "desktop" : "unknown";
    await AdminLoginEvent.create({ user: user._id, outcome: "SUCCESS", ip: String(req.ip || "").slice(0, 100), userAgent: String(req.get("User-Agent") || "").slice(0, 500), deviceType });
  }

  const tokens = issueAuthTokens(user);

  setAuthCookies(res, tokens);
  await recordAuthAnalytics(req, user, "LOGIN");

  return sendResponse(res, 200, "Login successful", {
    user: sanitizeUser(user),
    ...(req.get("X-OnlyMe-Client") === "mobile" ? { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken } : {}),
  });
});

export const forgotPassword = asyncHandler(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, "Enter a valid email address");

  const user = await User.findOne({ email, status: { $ne: "deleted" } });
  if (user) {
    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    user.resetPasswordToken = tokenHash;
    user.resetPasswordExpires = new Date(Date.now() + 30 * 60 * 1000);
    await user.save({ validateModifiedOnly: true });
    const resetUrl = `${env.clientUrl.replace(/\/+$/u, "")}/reset-password/${token}`;
    try {
      const delivery = await sendPasswordResetEmail({ idempotencyKey: `password-reset-${String(user._id)}-${tokenHash.slice(0, 12)}`, name: user.name, resetUrl, to: user.email });
      if (delivery.skipped) console.warn("Password reset email skipped", { reason: delivery.reason, userId: String(user._id) });
    } catch {
      user.resetPasswordToken = undefined;
      user.resetPasswordExpires = undefined;
      await user.save({ validateModifiedOnly: true });
      throw new ApiError(503, "We could not send the reset email. Please try again shortly.");
    }
  }

  return sendResponse(res, 200, "If an account exists for that email, a reset link has been sent", {});
});

export const resetPassword = asyncHandler(async (req, res) => {
  const token = String(req.params.token || "");
  const password = String(req.body.password || "");
  if (!/^[a-f0-9]{64}$/i.test(token)) throw new ApiError(400, "This reset link is invalid or has expired");
  if (password.length < 8) throw new ApiError(400, "Password must be at least 8 characters");

  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const user = await User.findOne({ resetPasswordToken: tokenHash, resetPasswordExpires: { $gt: new Date() }, status: { $ne: "deleted" } }).select("+resetPasswordToken +resetPasswordExpires +password");
  if (!user) throw new ApiError(400, "This reset link is invalid or has expired");

  user.password = password;
  user.resetPasswordToken = undefined;
  user.resetPasswordExpires = undefined;
  user.authVersion = (user.authVersion || 0) + 1;
  await user.save();
  clearAuthCookies(res);
  return sendResponse(res, 200, "Password reset successfully", {});
});

const googleStateCookie = { httpOnly: true, sameSite: "lax", secure: env.nodeEnv === "production", path: "/api/auth/google", maxAge: 10 * 60 * 1000 };
const googleMobileCookie = { ...googleStateCookie };
function mobileGoogleContext(req) {
  try { const value = jwt.verify(req?.cookies?.googleMobileContext || '', env.refreshSecret); return value.kind === 'mobile-google' ? value : null; } catch { return null; }
}
const googleFailure = (res, reason, req) => {
  const mobile = mobileGoogleContext(req);
  res.clearCookie('googleMobileContext', googleMobileCookie);
  return res.redirect(mobile ? 'onlyme://auth/google?error=' + encodeURIComponent(reason) : env.clientUrl.replace(/\/+$/u, '') + '/login?google_error=' + encodeURIComponent(reason));
};

export const exchangeMobileGoogle = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const saved = await consumeMobileOAuthCode(req.body?.code, req.body?.verifier);
  const user = await User.findById(saved.user);
  assertSavedLoginUser(user, saved);
  assertAccountAge(user);
  const tokens = issueAuthTokens(user);
  setAuthCookies(res, tokens);
  await recordAuthAnalytics(req, user, 'LOGIN');
  return sendResponse(res, 200, 'Google login successful', { user: sanitizeUser(user), ...tokens });
});

export const googleLogin = asyncHandler(async (req, res) => {
  if (!env.googleClientId || !env.googleClientSecret) throw new ApiError(503, "Google login is not configured");
  const state = crypto.randomBytes(24).toString("base64url");
  if (req.query.mobile === '1') {
    const challenge = String(req.query.challenge || '');
    if (!/^[a-f0-9]{64}$/.test(challenge)) throw new ApiError(400, 'Invalid mobile login challenge');
    res.cookie('googleMobileContext', jwt.sign({ kind: 'mobile-google', challenge, state }, env.refreshSecret, { expiresIn: '10m' }), googleMobileCookie);
  } else res.clearCookie('googleMobileContext', googleMobileCookie);
  res.cookie("googleOAuthState", state, googleStateCookie);
  const params = new URLSearchParams({ client_id: env.googleClientId, redirect_uri: env.googleCallbackUrl, response_type: "code", scope: "openid email profile", state, prompt: "select_account" });
  return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

export const googleCallback = asyncHandler(async (req, res) => {
  const fail = reason => googleFailure(res, reason, req);
  const mobile = mobileGoogleContext(req);
  const state = String(req.query.state || "");
  if (!state || state !== req.cookies.googleOAuthState || !req.query.code) return fail("Google sign-in could not be verified");
  if (mobile && mobile.state !== state) return fail('Google sign-in could not be verified');
  res.clearCookie("googleOAuthState", googleStateCookie);
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code: String(req.query.code), client_id: env.googleClientId, client_secret: env.googleClientSecret, redirect_uri: env.googleCallbackUrl, grant_type: "authorization_code" }) });
  if (!tokenResponse.ok) return fail("Google sign-in was rejected");
  const token = await tokenResponse.json();
  const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${token.access_token}` } });
  if (!profileResponse.ok) return fail("Google profile could not be loaded");
  const profile = await profileResponse.json();
  if (!profile.email || profile.email_verified !== true) return fail("Google must provide a verified email address");
  const email = String(profile.email).trim().toLowerCase();
  let user = await User.findOne({ $or: [{ googleId: profile.sub }, { email }] });
  if (user?.role === "admin") return fail("Administrator accounts must use password sign-in");
  if (user) {
    if (user.googleId && user.googleId !== profile.sub) return fail("This email is linked to another Google account");
    user.googleId = profile.sub;
    if (!user.avatar && profile.picture) user.avatar = profile.picture;
    await user.save({ validateModifiedOnly: true });
  } else {
    const root = String(profile.name || email.split("@")[0]).toLowerCase().replace(/[^a-z0-9_]/gu, "").slice(0, 20) || "member";
    let username = root;
    for (let suffix = 0; await User.exists({ username }); suffix += 1) username = `${root.slice(0, 16)}${suffix + 1}`;
    user = await User.create({ name: String(profile.name || email.split("@")[0]).slice(0, 100), username, email, googleId: profile.sub, avatar: profile.picture || "", password: crypto.randomBytes(32).toString("base64url"), role: "fan", profileType: "personal", creatorApprovalStatus: null, accountType: "REAL" });
    await FanProfile.create({ user: user._id });
  }
  assertAccountAge(user);
  if (user.unsafeRestrictedUntil > new Date()) throw new ApiError(403, "Account temporarily restricted after repeated unsafe meet-up reports. Contact hello@atseen.com for review.", "MEETUP_SAFETY_RESTRICTED");
  if (user.status !== "active") return fail("This account is not available");
  if (user.twoFactorEnabled) return fail("This account uses two-factor authentication. Sign in with your password and authenticator code.");
  if (user.loginRestrictedUntil > new Date()) return fail('Account access is restricted');
  if (mobile) {
    const code = await createMobileOAuthCode(user, mobile.challenge);
    res.clearCookie('googleMobileContext', googleMobileCookie);
    return res.redirect('onlyme://auth/google?code=' + code);
  }
  const tokens = issueAuthTokens(user);
  setAuthCookies(res, tokens);
  return res.redirect(`${env.clientUrl.replace(/\/+$/u, "")}/login?google=success`);
});

export const logout = asyncHandler(async (_req, res) => {
  clearAuthCookies(res);
  return sendResponse(res, 200, "Logout successful");
});

export const deleteAccount = asyncHandler(async (req, res) => {
  const user = await changeAccountOwnership(req.user, "delete", req.body?.acknowledgeEarningsLoss === true);
  req.app.get("io")?.in(`user:${req.user._id}`).disconnectSockets(true);
  clearAuthCookies(res);
  return sendResponse(res, 200, "Account deletion requested", {
    deletionRequestedAt: user.deletionRequestedAt,
    deletionScheduledAt: user.deletionScheduledAt,
  });
});

export const getAccountOwnership = asyncHandler(async (req, res) => sendResponse(res, 200, "Account ownership fetched", await accountOwnershipSummary(req.user)));
export const deactivateAccount = asyncHandler(async (req, res) => {
  await changeAccountOwnership(req.user, "deactivate");
  req.app.get("io")?.in(`user:${req.user._id}`).disconnectSockets(true);
  clearAuthCookies(res);
  return sendResponse(res, 200, "Account deactivated");
});

export const refreshSession = asyncHandler(async (req, res) => {
  const mobileClient = req.get("X-OnlyMe-Client") === "mobile";
  const refreshToken = req.cookies.refreshToken || (mobileClient ? req.body.refreshToken : null);
  if (!refreshToken) {
    throw new ApiError(401, "Refresh token is required");
  }

  let decoded;
  try {
    decoded = jwt.verify(refreshToken, env.refreshSecret);
  } catch {
    clearAuthCookies(res);
    throw new ApiError(401, "Refresh token is invalid or expired");
  }

  const user = await User.findById(decoded.sub);
  if (user) assertAccountAge(user);
  if (user?.unsafeRestrictedUntil > new Date()) throw new ApiError(403, "Account temporarily restricted after repeated unsafe meet-up reports. Contact hello@atseen.com for review.", "MEETUP_SAFETY_RESTRICTED");
  if (!user || user.status !== "active" || (decoded.authVersion || 0) !== (user.authVersion || 0) || (user.loginRestrictedUntil && user.loginRestrictedUntil > new Date())) {
    clearAuthCookies(res);
    throw new ApiError(401, user?.loginRestrictedUntil > new Date() ? `Account access is restricted until ${user.loginRestrictedUntil.toISOString()}` : "User is not available");
  }

  const tokens = issueAuthTokens(user);
  setAuthCookies(res, tokens);
  return sendResponse(res, 200, "Session refreshed", mobileClient ? { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken } : {});
});

export const getMe = asyncHandler(async (req, res) => {
  return sendResponse(res, 200, "Authenticated user fetched", {
    user: sanitizeUser(req.user),
  });
});

export const updateProfileType = asyncHandler(async (req, res) => {
  if (req.user.role === "admin") throw new ApiError(403, "Administrator account type cannot be changed here");
  const profileType = String(req.body.profileType || "").trim().toLowerCase();
  if (!["personal", "creator", "business"].includes(profileType)) throw new ApiError(400, "Choose Personal, Creator, or Business");
  if (req.body.confirmed !== true) throw new ApiError(400, "Confirm the account type change");
  const category = String(req.body.category || "").trim().slice(0, 40);
  if (profileType === "personal" || category) req.user.profileCategory = profileType === "personal" ? "" : category;
  const contactButtons = [...new Set((Array.isArray(req.body.contactButtons) ? req.body.contactButtons : []).map((item) => String(item || "").trim().toLowerCase()))]
    .filter((item) => ["call", "directions", "website"].includes(item));
  req.user.profileType = profileType;
  req.user.profileAccountType = profileType;
  if (profileType === "personal") req.user.businessContact = { call: "", directions: "", website: "" };
  if (profileType !== "business") req.user.businessContactButtons = [];
  if (profileType !== "business") req.user.businessContactButtonsConfigured = false;
  if (profileType === "business") {
    req.user.businessContactButtons = contactButtons;
    req.user.businessContactButtonsConfigured = true;
  }
  await req.user.save({ validateModifiedOnly: true });
  if (["creator", "business"].includes(profileType)) {
    const profileUpdate = category ? { $set: { category, categories: [category] } } : {};
    await CreatorProfile.findOneAndUpdate(
      { user: req.user._id },
      { ...profileUpdate, $setOnInsert: { user: req.user._id, verificationStatus: "pending" } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }
  return sendResponse(res, 200, "Account type updated", { user: sanitizeUser(req.user) });
});


export const saveDeviceLogin = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  return sendResponse(res, 200, 'Login saved', await createSavedLogin(req.user));
});
export const resumeDeviceLogin = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const token = savedLoginToken(req.body);
  const credential = await SavedLogin.findOne({ tokenHash: savedLoginHash(token), expiresAt: { $gt: new Date() } });
  if (!credential) throw new ApiError(401, 'Please sign in with your password again.');
  const user = await User.findById(credential.user);
  assertSavedLoginUser(user, credential); assertAccountAge(user);
  const tokens = issueAuthTokens(user); setAuthCookies(res, tokens);
  await recordAuthAnalytics(req, user, 'LOGIN');
  return sendResponse(res, 200, 'Login successful', { user: sanitizeUser(user), ...tokens });
});
export const forgetDeviceLogin = asyncHandler(async (req, res) => {
  const token = savedLoginToken(req.body);
  await SavedLogin.deleteOne({ tokenHash: savedLoginHash(token) });
  return sendResponse(res, 200, 'Saved login removed', {});
});
