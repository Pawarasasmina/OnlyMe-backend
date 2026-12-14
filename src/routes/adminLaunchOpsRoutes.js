import { Router } from "express";
import { requireAdminPermission, requireAdminRole, effectiveAdminRole } from "../middleware/adminPermissionMiddleware.js";
import { permissionsForRole } from "../services/adminPermissionService.js";
import ApiError from "../utils/ApiError.js";
import { getSupportTicket, listSupportTickets, replySupportTicket, setSupportTicketStatus } from "../controllers/supportTicketController.js";
import { searchBoostTargets, createDiscoverBoost, endDiscoverBoost, getBuySellRules, getOwnerDailyView, listChildSafetyCases, listDiscoverBoosts, listDreamsForReview, markChildSafety, reviewDream, updateBuySellRules, updateChildSafetyAuthority } from "../controllers/launchOpsController.js";

// Batch 2 admin tools: A16 support inbox, B4 boosts, B23 Dream review, A8 child safety, B25 owner view, B22 Buy & Sell rules.
// Mounted under /admin after protect + 2FA (see routes/index.js).
const router = Router();

const requireAnyAdminPermission = (...keys) => async (req, _res, next) => {
  try {
    const role = effectiveAdminRole(req.user);
    if (!role) return next(new ApiError(403, "Administrator access is required"));
    if (role !== "MAIN_ADMIN") {
      const permissions = await permissionsForRole(role);
      if (!keys.some((key) => permissions.includes(key))) return next(new ApiError(403, "Your role does not have permission to use this feature"));
    }
    req.adminRole = role;
    return next();
  } catch (error) { return next(error); }
};

// A16 — support inbox (moderators handle accounts/safety, finance handles coins and payouts)
router.get("/support-tickets", requireAnyAdminPermission("users.view", "finance.view"), listSupportTickets);
router.get("/support-tickets/:id", requireAnyAdminPermission("users.view", "finance.view"), getSupportTicket);
router.post("/support-tickets/:id/reply", requireAnyAdminPermission("users.manage", "finance.manage"), replySupportTicket);
router.post("/support-tickets/:id/status", requireAnyAdminPermission("users.manage", "finance.manage"), setSupportTicketStatus);

// B4 — boost / pin to Discover
router.get("/discover-boosts", requireAdminPermission("recommendations.manage"), listDiscoverBoosts);
router.get("/discover-boosts/search", requireAdminPermission("recommendations.manage"), searchBoostTargets);
router.post("/discover-boosts", requireAdminPermission("recommendations.manage"), createDiscoverBoost);
router.post("/discover-boosts/:id/end", requireAdminPermission("recommendations.manage"), endDiscoverBoost);

// B23 — Dream review
router.get("/dreams/review", requireAdminPermission("moderation.view"), listDreamsForReview);
router.post("/dreams/:id/review", requireAdminPermission("moderation.manage"), reviewDream);

// A8 — child safety (any moderator can mark; only the Main Admin closes the authority step)
router.post("/child-safety/:model/:id", requireAdminPermission("moderation.manage"), markChildSafety);
router.get("/child-safety", requireAdminPermission("moderation.view"), listChildSafetyCases);
router.post("/child-safety/cases/:id/authority", requireAdminRole("MAIN_ADMIN"), updateChildSafetyAuthority);

// B25 — owner daily view
router.get("/owner-view", requireAdminRole("MAIN_ADMIN"), getOwnerDailyView);

// B22 — Buy & Sell rules
router.get("/buy-sell-rules", requireAdminPermission("moderation.view"), getBuySellRules);
router.put("/buy-sell-rules", requireAdminPermission("moderation.manage"), updateBuySellRules);

export default router;
