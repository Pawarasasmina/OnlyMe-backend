import { normalizeAccountType } from "../constants/accountTypeConstants.js";

export const STORY_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const PERMANENT_TEST_STORY_EXPIRY = new Date("9999-12-31T23:59:59.999Z");
export const PERMANENT_STORY_EXPIRY = PERMANENT_TEST_STORY_EXPIRY;
// Only REAL users' stories expire after 24h. Demo accounts (SEED and TEST) keep their
// stories until the user or an admin deletes them.
export const PERMANENT_STORY_ACCOUNT_TYPES = ["SEED", "TEST"];

export function isPermanentStoryAccount(accountType) {
  return PERMANENT_STORY_ACCOUNT_TYPES.includes(normalizeAccountType(accountType));
}

export function storyExpiresAt(accountType, now = new Date()) {
  if (isPermanentStoryAccount(accountType)) return new Date(PERMANENT_STORY_EXPIRY);
  return new Date(new Date(now).getTime() + STORY_LIFETIME_MS);
}

// Kept for existing imports; now covers every demo account type (SEED and TEST).
export const isPermanentTestStory = isPermanentStoryAccount;
