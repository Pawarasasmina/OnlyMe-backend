// B19: brings existing stories in line with the expiry rule:
//   - REAL accounts: stories expire 24h after posting. Stories stuck with a longer expiry are corrected
//     (already-overdue ones get a 1-hour grace period instead of disappearing instantly).
//   - Demo accounts (SEED and TEST): stories stay until the user or an admin deletes them, so
//     live stories that would still expire are made permanent.
// Stories under an active legal hold are never touched. Highlights keep their own copy.
//   npm run stories:fix-expiry:dry-run   → report only, changes nothing
//   npm run stories:fix-expiry           → apply
import mongoose from "mongoose";
import { connectDb } from "../config/db.js";
import Story from "../models/Story.js";
import User from "../models/User.js";
import LegalHold from "../models/LegalHold.js";
import { PERMANENT_STORY_EXPIRY, STORY_LIFETIME_MS, isPermanentStoryAccount } from "../services/storyExpiryService.js";

const apply = process.argv.includes("--apply");
const GRACE_MS = 60 * 60 * 1000;

async function main() {
  await connectDb();
  try {
    const now = new Date();
    const stories = await Story.find({ expiresAt: { $gt: now } }).select("creator createdAt expiresAt").lean();
    const creatorIds = [...new Set(stories.map((story) => String(story.creator)))];
    const typeById = new Map((await User.find({ _id: { $in: creatorIds } }).select("+accountType").lean()).map((user) => [String(user._id), user.accountType]));
    const heldIds = new Set((await LegalHold.find({ targetType: "CONTENT", active: true, targetId: { $in: stories.map((story) => String(story._id)) } }).select("targetId").lean()).map((hold) => String(hold.targetId)));

    const plan = [];
    for (const story of stories) {
      if (heldIds.has(String(story._id)) || !typeById.has(String(story.creator))) continue;
      const accountType = typeById.get(String(story.creator));
      const current = new Date(story.expiresAt);
      if (isPermanentStoryAccount(accountType)) {
        if (current.getTime() < PERMANENT_STORY_EXPIRY.getTime()) plan.push({ id: String(story._id), accountType: accountType || "SEED", change: "make permanent", currentExpiry: current, newExpiry: new Date(PERMANENT_STORY_EXPIRY) });
        continue;
      }
      const correct = new Date(new Date(story.createdAt).getTime() + STORY_LIFETIME_MS);
      if (current.getTime() > correct.getTime() + 60 * 1000) {
        const next = correct > now ? correct : new Date(now.getTime() + GRACE_MS);
        plan.push({ id: String(story._id), accountType, change: "expire 24h after posting", currentExpiry: current, newExpiry: next });
      }
    }

    console.log(JSON.stringify({
      dryRun: !apply,
      liveStoriesChecked: stories.length,
      skippedLegalHold: heldIds.size,
      demoStoriesMadePermanent: plan.filter((row) => row.change === "make permanent").length,
      realStoriesShortened: plan.filter((row) => row.change !== "make permanent").length,
    }, null, 2));
    if (plan.length) console.table(plan.slice(0, 50).map((row) => ({ ...row, currentExpiry: row.currentExpiry.toISOString(), newExpiry: row.newExpiry.toISOString() })));

    if (apply && plan.length) {
      const result = await Story.bulkWrite(plan.map((row) => ({ updateOne: { filter: { _id: row.id }, update: { $set: { expiresAt: row.newExpiry } } } })));
      console.log(`Updated ${result.modifiedCount} stories`);
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
