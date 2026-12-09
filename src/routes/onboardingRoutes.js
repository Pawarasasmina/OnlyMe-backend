import rateLimit from 'express-rate-limit';
import { matchContacts } from '../controllers/onboardingContactsController.js';
import { Router } from "express";
import {
  getOnboarding,
  getOnboardingChecklist,
  getSuggestions,
  postChecklistDismiss,
  postChecklistEvent,
  postComplete,
  postSkip,
  putChecklist,
  putInstincts,
  putInterests,
  putPeople,
  putProfileType,
  putFace,
  putTicket,
  putWelcome,
} from "../controllers/onboardingController.js";
import { protect } from "../middleware/authMiddleware.js";
import { authorize } from "../middleware/roleMiddleware.js";

const router = Router();

router.use(protect, authorize("fan", "creator", "admin"));

router.get("/", getOnboarding);
router.put("/welcome", putWelcome);
router.put("/interests", putInterests);
router.put("/account-type", putProfileType);
router.put("/show-your-face", putFace);
router.put("/instincts", putInstincts);
router.post('/contacts/match', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, keyGenerator: req => String(req.user._id), standardHeaders: true, legacyHeaders: false }), matchContacts);
router.get("/suggestions", getSuggestions);
router.get("/suggested-people", getSuggestions);
router.put("/people", putPeople);
router.put("/ticket", putTicket);
router.post("/follow", putPeople);
router.put("/checklist", putChecklist);
router.post("/complete", postComplete);
router.post("/skip", postSkip);
router.get("/checklist", getOnboardingChecklist);
router.post("/checklist/events", postChecklistEvent);
router.post("/checklist/dismiss", postChecklistDismiss);

export default router;
