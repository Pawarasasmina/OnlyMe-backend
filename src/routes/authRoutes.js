import { exchangeMobileGoogle } from '../controllers/authController.js';
import rateLimit from 'express-rate-limit';
import { saveDeviceLogin, resumeDeviceLogin, forgetDeviceLogin } from '../controllers/authController.js';
import { Router } from "express";
import { deactivateAccount, getAccountOwnership, deleteAccount, forgotPassword, getMe, googleCallback, googleLogin, login, logout, refreshSession, register, resetPassword, updateProfileType } from "../controllers/authController.js";
import { protect } from "../middleware/authMiddleware.js";

const router = Router();

const savedLoginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
router.post('/google/mobile-exchange', savedLoginLimiter, exchangeMobileGoogle);
router.post('/saved-login', savedLoginLimiter, protect, saveDeviceLogin);
router.post('/saved-login/resume', savedLoginLimiter, resumeDeviceLogin);
router.post('/saved-login/forget', savedLoginLimiter, forgetDeviceLogin);
router.post("/register", register);
router.post("/login", login);
router.post("/forgot-password", forgotPassword);
router.post("/reset-password/:token", resetPassword);
router.get("/google", googleLogin);
router.get("/google/callback", googleCallback);
router.post("/logout", logout);
router.post("/refresh", refreshSession);
router.get("/me", protect, getMe);
router.put("/profile-type", protect, updateProfileType);
router.delete("/account", protect, deleteAccount);
router.get("/account/ownership", protect, getAccountOwnership);
router.post("/account/deactivate", protect, deactivateAccount);

export default router;
