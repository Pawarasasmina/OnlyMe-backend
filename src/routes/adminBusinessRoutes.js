import { Router } from "express";
import { protect } from "../middleware/authMiddleware.js";
import { authorize } from "../middleware/roleMiddleware.js";
import { requireAdminRole, requireIdentityReviewAccess } from "../middleware/adminPermissionMiddleware.js";
import { listBusinessApplications, reviewBusiness, streamBusinessDocument, supportInbox, resolveBookingDispute, listBusinessOffers, moderateBusinessOffer } from "../controllers/businessController.js";
const router = Router();
// A6: limit the Main Admin / Moderator check to this file's own paths. Applied without a path, it
// blocked every later /admin route (e.g. /admin/users) for Finance, because this router is mounted on /admin.
router.use(["/business-verifications", "/support-inbox", "/business-offers"], protect, authorize("admin"), requireAdminRole("MAIN_ADMIN", "MODERATOR"));
router.use("/business-verifications", requireIdentityReviewAccess);
router.get("/business-verifications", listBusinessApplications);
router.post("/business-verifications/:id/review", reviewBusiness);
router.get("/business-verifications/:id/document", streamBusinessDocument);
router.get("/support-inbox", supportInbox);
router.get("/business-offers", listBusinessOffers);
router.post("/business-offers/:id/review", moderateBusinessOffer);
router.post("/support-inbox/:id/resolve", resolveBookingDispute);
export default router;
