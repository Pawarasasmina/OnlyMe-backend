import { Router } from "express";
import { getGiftThanks, acknowledgeGiftThanks } from "../controllers/giftThanksController.js";
import {
  acknowledgeAllFanActivity,
  acknowledgeFanActivity,
  getFanActivity,
  getFanDashboard,
  getFanMessages,
  getFanPurchases,
  getFanSubscriptions,
  getFanWallet,
} from "../controllers/fanController.js";
import { protect } from "../middleware/authMiddleware.js";
import { authorize } from "../middleware/roleMiddleware.js";

const router = Router();

router.use(protect, authorize("fan", "creator"));

router.get("/dashboard", getFanDashboard);
router.get("/subscriptions", getFanSubscriptions);
router.get("/wallet", getFanWallet);
router.get("/purchases", getFanPurchases);
router.get("/messages", getFanMessages);
router.get("/activity", getFanActivity);
router.get("/gift-thanks", getGiftThanks);
router.post("/gift-thanks/:id/acknowledge", acknowledgeGiftThanks);
router.post("/activity/acknowledge-all", acknowledgeAllFanActivity);
router.post("/activity/:activityId/acknowledge", acknowledgeFanActivity);

export default router;
