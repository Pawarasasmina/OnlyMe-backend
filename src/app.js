import express from "express";
import path from "node:path";
import { monitoringRequestMiddleware } from "./services/internalMonitoringService.js";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import routes from "./routes/index.js";
import manualBankRoutes from "./routes/manualBankRoutes.js";
import identityRoutes from "./routes/identityRoutes.js";
import { stripeIdentityWebhook } from "./controllers/stripeIdentityWebhook.js";
import { env } from "./config/env.js";
import { errorHandler } from "./middleware/errorMiddleware.js";
import { notFoundHandler } from "./middleware/notFoundMiddleware.js";
import { assertPrivateStorageConfiguration } from "./services/privateDocumentStorageService.js";
import mongoose from "mongoose";

import { csrfProtection } from "./middleware/csrfMiddleware.js";
import { sendOwnerOperationalAlert } from "./services/operationalAlertService.js";

assertPrivateStorageConfiguration();


const app = express();
app.disable("x-powered-by");
if (env.trustProxy) app.set("trust proxy", env.trustProxy);
const allowedOrigins = new Set([
  env.clientUrl,
  env.clientUrl?.replace("localhost", "127.0.0.1"),
  env.clientUrl?.replace("127.0.0.1", "localhost"),
].filter(Boolean));

function isLocalDevOrigin(origin) {
  if (env.nodeEnv === "production") {
    return false;
  }

  try {
    const url = new URL(origin);
    return url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  } catch {
    return false;
  }
}

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin) || isLocalDevOrigin(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  })
);
app.use(helmet());
app.use(morgan(env.nodeEnv === "production" ? "combined" : "dev"));
app.use(monitoringRequestMiddleware);
app.get("/api/health/live", (_req, res) => res.status(200).json({ success: true, message: "ATSEEN API process is alive", data: {} }));
app.get("/api/health/ready", (_req, res) => {
  const ready = !app.get("shuttingDown") && mongoose.connection.readyState === 1;
  return res.status(ready ? 200 : 503).json({ success: ready, message: ready ? "ATSEEN API is ready" : "Database is unavailable", data: {} });
});
app.post("/api/identity/webhook", express.raw({ type: "application/json", limit: "1mb" }), stripeIdentityWebhook);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.post("/api/internal/operational-alert", async (req, res, next) => {
  try {
    if (!env.operationalAlertWebhookSecret || req.get("X-Operational-Alert-Secret") !== env.operationalAlertWebhookSecret) return res.status(401).json({ success: false, message: "Invalid operational alert secret" });
    const type = String(req.body?.type || "").toUpperCase();
    if (!["CHARGEBACK_SPIKE", "DOWNTIME", "RECOVERY"].includes(type)) return res.status(400).json({ success: false, message: "Unsupported operational alert type" });
    const count = Math.max(1, Number(req.body?.count) || 1); const occurredAt = new Date(req.body?.occurredAt || Date.now());
    const key = String(req.body?.eventId || `${type}:${occurredAt.toISOString()}`).slice(0, 200);
    const copy = type === "CHARGEBACK_SPIKE" ? `⚠️ @seen chargeback spike\n${count} chargebacks reported\nTime: ${occurredAt.toISOString()}\nReview the payments dashboard.` : type === "DOWNTIME" ? `🔴 @seen downtime detected\nTime: ${occurredAt.toISOString()}\nCheck hosting and database health.` : `✅ @seen service recovered\nTime: ${occurredAt.toISOString()}`;
    await sendOwnerOperationalAlert(type, key, copy);
    return res.status(202).json({ success: true, message: "Operational alert accepted", data: {} });
  } catch (error) { return next(error); }
});
app.use(csrfProtection);
app.use("/uploads", express.static(path.resolve("uploads"), {
  etag: true,
  lastModified: true,
  maxAge: env.nodeEnv === "production" ? "7d" : 0,
  setHeaders(res) {
    if (env.nodeEnv === "production") res.setHeader("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400");
  },
}));
const rateLimitResponse = (_req, res) => res.status(429).json({ success: false, message: "Too many requests. Please wait a moment and try again.", data: {}, code: "RATE_LIMITED" });
app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: env.apiRateLimit, skip: (req) => ["/api/health", "/api/messages", "/api/calls"].some((path) => req.originalUrl.startsWith(path)), standardHeaders: true, legacyHeaders: false, handler: rateLimitResponse, passOnStoreError: true }));

// Keep independent counters for each authentication flow. Sharing one counter
// meant routine refreshes and registrations could lock a client out of login.
// Successful login/register/refresh requests are not brute-force attempts, so
// only failed requests consume those limits. Password recovery remains capped
// on every request to prevent email abuse.
const authLimiter = (options = {}) => rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.authRateLimit,
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimitResponse,
  passOnStoreError: true,
  ...options,
});
app.use("/api/auth/login", authLimiter({ skipSuccessfulRequests: true }));
app.use("/api/auth/register", authLimiter({ skipSuccessfulRequests: true }));
app.use("/api/auth/refresh", authLimiter({ skipSuccessfulRequests: true }));
app.use("/api/auth/forgot-password", authLimiter());
app.use("/api/auth/reset-password", authLimiter());

app.use("/api", routes);
app.use("/api/identity", manualBankRoutes);
app.use("/api/identity", identityRoutes);
app.use(notFoundHandler);

app.use(errorHandler);

export default app;

