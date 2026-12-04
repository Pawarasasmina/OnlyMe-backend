import { exportAdminAnalytics, getAdminAnalytics } from "../services/adminAnalyticsService.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendResponse } from "../utils/response.js";
import ApiError from "../utils/ApiError.js";

// Moderators only see the Moderation part of Analytics (client review, Analytics tabs).
export const moderatorAnalyticsView = (report) => ({
  range: report.range,
  moderatorView: true,
  summary: {},
  moderation: report.moderation,
  dataAvailability: report.dataAvailability,
  supportedMetrics: { notice: report.supportedMetrics?.notice },
});

export const getAnalyticsReport = asyncHandler(async (req, res) => {
  const report = await getAdminAnalytics(req.query);
  return sendResponse(res, 200, "Admin analytics fetched", req.adminRole === "MODERATOR" ? moderatorAnalyticsView(report) : report);
});

export const exportAnalyticsReport = asyncHandler(async (req, res) => {
  if (req.adminRole === "MODERATOR") throw new ApiError(403, "Moderators can view the Moderation analytics only");
  const format = String(req.query.format || "json").toLowerCase();
  const exported = await exportAdminAnalytics(req.query);

  if (format === "csv") {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=atseen-analytics-report.csv");
    return res.status(200).send(exported);
  }
  if (format === "pdf") {
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=atseen-analytics-report.pdf");
    return res.status(200).send(exported);
  }

  return sendResponse(res, 200, "Admin analytics export generated", exported);
});
