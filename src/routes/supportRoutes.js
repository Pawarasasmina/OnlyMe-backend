import { Router } from "express";
import { protect } from "../middleware/authMiddleware.js";
import { createSupportTicket, listMySupportTickets, replyToMySupportTicket } from "../controllers/supportTicketController.js";

// A16 — user side of the support inbox (Settings → Report a problem).
const router = Router();
router.use(protect);
router.get("/tickets", listMySupportTickets);
router.post("/tickets", createSupportTicket);
router.post("/tickets/:id/messages", replyToMySupportTicket);
export default router;
