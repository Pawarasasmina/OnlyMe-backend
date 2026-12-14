import { Router } from "express";
import { approveNewCreator, listReachLimits, setReachLimit } from "../controllers/reachLimitController.js";
import { protect } from "../middleware/authMiddleware.js";
import { authorize } from "../middleware/roleMiddleware.js";
import { requireAdminPermission, requireAdminRole } from "../middleware/adminPermissionMiddleware.js";
import { acknowledgeUnifiedReport, actionUnifiedReport, createLegalHold, exportHistory, getAdminUserDetail, getAlertSettings, getFinancialUser, getModerationPolicy, getOperationsDashboard, getUnifiedReport, holdPayouts, listAppeals, listAuditEvents, listLegalHolds, listUnifiedReports, releaseLegalHold, releasePayouts, reviewAppeal, searchGovernanceTargets, testAlertChannel, updateAlertSettings, updateModerationPolicy, enforceUser } from "../controllers/adminOperationsController.js";

import { exportContentHistory, exportUserPackage } from "../controllers/adminExportController.js";
import { listMembershipWorlds, getWorldMemberships, adminCancelMembership, adminRefundMembershipPayment } from "../controllers/adminWorldMembershipController.js";
import { adminFinancialMutationLimit } from "../middleware/financialRateLimit.js";
import { getAdminUserSummary } from "../controllers/adminUserSummaryController.js";
import { createOffPlatformRule, listOffPlatformRules, testOffPlatformText, updateOffPlatformRule } from "../controllers/offPlatformRuleController.js";
import { getMonitoringStatus } from "../controllers/monitoringController.js";

const router = Router();
router.use(protect, authorize("admin"));
router.get("/monitoring", requireAdminRole("MAIN_ADMIN"), getMonitoringStatus);
router.get("/operations/dashboard", requireAdminPermission("dashboard.view"), getOperationsDashboard);
router.get("/reports", requireAdminPermission("moderation.view"), listUnifiedReports);
router.get("/reports/:model/:id", requireAdminPermission("moderation.view"), getUnifiedReport);
router.post("/reports/:model/:id/acknowledge", requireAdminPermission("moderation.manage"), acknowledgeUnifiedReport);
router.post("/reports/:model/:id/action", requireAdminPermission("moderation.manage"), actionUnifiedReport);
router.get("/appeals", requireAdminPermission("moderation.view"), listAppeals);
router.post("/appeals/:id/review", requireAdminPermission("moderation.manage"), reviewAppeal);
router.get("/moderation-policy", requireAdminPermission("moderation.view"), getModerationPolicy);
router.put("/moderation-policy", requireAdminPermission("governance.manage"), updateModerationPolicy);
router.get("/alert-settings", requireAdminPermission("governance.view"), getAlertSettings);
router.put("/alert-settings", requireAdminPermission("governance.manage"), updateAlertSettings);
router.post("/alert-settings/test", requireAdminPermission("governance.manage"), testAlertChannel);
router.get("/users/:id/investigation", requireAdminPermission("users.view"), getAdminUserDetail);
router.get("/users/:id/summary", requireAdminPermission("users.view"), getAdminUserSummary); // B14
// B1: off-platform payment filter blocklist
router.get("/off-platform-rules", requireAdminPermission("moderation.view"), listOffPlatformRules);
router.post("/off-platform-rules", requireAdminPermission("moderation.manage"), createOffPlatformRule);
router.patch("/off-platform-rules/:id", requireAdminPermission("moderation.manage"), updateOffPlatformRule);
router.post("/off-platform-rules/test", requireAdminPermission("moderation.view"), testOffPlatformText);
router.post("/users/:id/enforce", requireAdminPermission("users.manage"), enforceUser);
router.get("/audit-log", requireAdminPermission("governance.view"), listAuditEvents);
router.get("/governance/targets", requireAdminPermission("governance.view"), searchGovernanceTargets);
router.post("/legal-holds", requireAdminPermission("governance.manage"), createLegalHold);
router.get("/legal-holds", requireAdminPermission("governance.view"), listLegalHolds);
router.post("/legal-holds/:id/release", requireAdminPermission("governance.manage"), releaseLegalHold);
router.get("/exports/history", requireAdminPermission("exports.manage"), exportHistory);
router.get("/exports/content", requireAdminPermission("exports.manage"), exportContentHistory);
router.get("/exports/user-package", requireAdminPermission("exports.manage"), exportUserPackage);
router.get("/finance/users/:id", requireAdminPermission("finance.view"), getFinancialUser);
router.post("/finance/users/:id/payout-hold", requireAdminPermission("finance.manage"), holdPayouts);
router.post("/finance/users/:id/payout-release", requireAdminPermission("finance.manage"), releasePayouts);
router.get("/world-memberships/worlds", requireAdminPermission("finance.view"), listMembershipWorlds);
router.get("/world-memberships/worlds/:worldId", requireAdminPermission("finance.view"), getWorldMemberships);
router.post("/world-memberships/:id/cancel", adminFinancialMutationLimit, requireAdminPermission("finance.manage"), adminCancelMembership);
router.post("/world-memberships/payments/:id/refund", adminFinancialMutationLimit, requireAdminPermission("finance.manage"), adminRefundMembershipPayment);
// B2/B3: limit reach + new creator review (moderators allowed per the role matrix)
router.get("/reach-limits", requireAdminPermission("moderation.view"), listReachLimits);
router.put("/reach-limits", requireAdminPermission("moderation.manage"), setReachLimit);
router.post("/reach-limits/approve-creator/:userId", requireAdminPermission("moderation.manage"), approveNewCreator);
export default router;
