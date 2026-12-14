import assert from "node:assert/strict";
import test from "node:test";
import { getModerationMetrics, normalizeModerationReport } from "./moderationMetricsService.js";
import MessageReport from "../models/MessageReport.js";
import PublicationReport from "../models/PublicationReport.js";

test("urgent safety reports receive the four-hour SLA when no deadline is stored", () => {
  const createdAt = new Date("2026-11-26T00:00:00.000Z");
  const report = normalizeModerationReport({ _id: "report-1", reason: "VIOLENCE", status: "RECEIVED", createdAt }, "MessageReport", new Date("2026-11-26T03:00:00.000Z"));
  assert.equal(report.priority, "URGENT");
  assert.equal(report.dueAt.toISOString(), "2026-11-26T04:00:00.000Z");
  assert.equal(report.overdue, false);
});

test("standard reports receive the 24-hour SLA and overdue state from the same normalizer", () => {
  const createdAt = new Date("2026-11-25T00:00:00.000Z");
  const report = normalizeModerationReport({ _id: "report-2", reason: "SPAM", status: "RECEIVED", createdAt }, "PublicationReport", new Date("2026-11-26T01:00:00.000Z"));
  assert.equal(report.priority, "STANDARD");
  assert.equal(report.dueAt.toISOString(), "2026-11-26T00:00:00.000Z");
  assert.equal(report.overdue, true);
});

test("shared queue totals include publication reports and legacy deadlines, excluding closed reports", async (t) => {
  const now = new Date("2026-12-14T12:00:00.000Z");
  const createdAt = new Date("2026-12-12T00:00:00.000Z");
  const past = new Date("2026-12-13T00:00:00.000Z");
  const future = new Date("2026-12-15T00:00:00.000Z");
  const messages = [
    { _id: "message-overdue", status: "RECEIVED", reason: "SPAM", createdAt, dueAt: past },
    { _id: "message-legacy", status: "REVIEWING", reason: "SPAM", createdAt },
    { _id: "message-future", status: "RECEIVED", reason: "SPAM", createdAt, dueAt: future },
    { _id: "message-resolved", status: "RESOLVED", reason: "SPAM", createdAt, dueAt: past, resolvedAt: past },
  ];
  const publications = [
    { _id: "publication-overdue", status: "REVIEWING", reason: "SPAM", createdAt, dueAt: past },
    { _id: "publication-legacy", status: "RECEIVED", reason: "VIOLENCE", createdAt },
    { _id: "publication-closed", status: "CLOSED", reason: "SPAM", createdAt, dueAt: past, resolvedAt: past },
  ];
  for (const [Model, rows] of [[MessageReport, messages], [PublicationReport, publications]]) {
    t.mock.method(Model, "find", (filter) => {
      const selected = rows.filter((row) => filter.status
        ? filter.status.$in.includes(row.status)
        : row.resolvedAt != null);
      return {
        select() { return this; },
        sort() { return this; },
        limit() { return this; },
        lean: async () => selected,
      };
    });
  }

  const metrics = await getModerationMetrics(now);

  assert.equal(metrics.summary.open, 5);
  assert.equal(metrics.summary.overdue, 4);
  assert.deepEqual(metrics.openRows.filter((row) => row.overdue).map((row) => row.id).sort(), [
    "message-legacy", "message-overdue", "publication-legacy", "publication-overdue",
  ]);
  assert.equal(metrics.summary.resolvedSampleSize, 2);
});
