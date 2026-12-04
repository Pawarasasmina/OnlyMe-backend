export const PUBLICATION_KINDS = ["SEEN", "WORLD", "PREMIUM_WORLD", "EXPERIENCE"];
export const PUBLICATION_STATUSES = ["DRAFT", "PENDING_REVIEW", "CHANGES_REQUESTED", "PUBLISHED", "REJECTED", "ARCHIVED", "REMOVED"];
export const PUBLICATION_VISIBILITIES = ["PUBLIC", "FRIENDS", "LINK_ONLY", "WORLD_MEMBERS"];
export const SEEN_CATEGORIES = ["Travel", "Fitness", "Lifestyle", "Business", "Tech", "Psychology", "Fashion", "Beauty", "Wellness", "Food"];
export const ACTIVE_PLANET_STATUSES = ["DRAFT", "PENDING_REVIEW", "CHANGES_REQUESTED", "PUBLISHED"];
export const EDITABLE_PUBLICATION_STATUSES = ["DRAFT", "CHANGES_REQUESTED"];
export const PUBLICATION_ACTIONS = ["DRAFT_CREATED", "DRAFT_UPDATED", "REVISION_STARTED", "REVISION_CANCELED", "CHAPTER_ADDED", "CHAPTER_UPDATED", "CHAPTER_REMOVED", "CHAPTERS_REORDERED", "SUBMITTED", "RESUBMITTED", "APPROVED", "CHANGES_REQUESTED", "REJECTED", "ARCHIVED", "RESTORED", "REMOVED", "LEGACY_LINKED"];
export const BLOCK_TYPES = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "VOICE", "LINK", "KEY_POINT", "HIGHLIGHT", "LIST", "POLL"];
export const TEXT_BLOCK_TYPES = ["TEXT", "KEY_POINT", "HIGHLIGHT"];
export const PREMIUM_PRICE_PRESETS = [90, 190, 290, 390, 500, 1000];
export const PREMIUM_PRICE_TOP_TIER = 1000;
export const PREMIUM_PRICE_CHANGE_COOLDOWN_DAYS = 30;
export const PREMIUM_PRICE_TOP_TIER_MIN_RESIDENTS = 100;
export const PREMIUM_PRICE_TOP_TIER_RENEWAL_MONTHS = 3;
export const PREMIUM_CREATOR_PAYOUT_SHARE = 0.68;
export const EXPERIENCE_PRICE_PRESETS = [90, 190, 290];
export const PREMIUM_RESIDENCY_DEFAULT_STARS = 190;
export const PREMIUM_WORLD_DEFAULT_CAPACITY = 250;
export const PREMIUM_WORLD_WAVE_SIZE = 100;
export const MAX_MODERATORS_PER_EXPERIENCE = 2;
export const PLANET_MARKER_COLORS = ["ICE_BLUE", "AMBER", "CORAL", "MINT", "LILAC", "WHITE"];
export const PUBLICATION_LIMITS = { title: 120, summary: 300, description: 2000, category: 40, tags: 15, tag: 40, chapterTitle: 120, chapterText: 2000, blockLabel: 120, seriesName: 24 };
export const KIND_RULES = {
  SEEN: { minChapters: 1, maxChapters: 10, pricingMode: ["FREE", "ONE_TIME"], previewMin: 1, previewMax: 10, placement: "SEEN" },
  WORLD: { minChapters: 1, maxChapters: 7, pricingMode: "FREE", previewMin: 1, previewMax: 7, placement: "PROFILE_ORBIT" },
  // World content is assembled from preview stories and included Experiences.
  // Chapters remain an internal storage detail for legacy records/story media.
  PREMIUM_WORLD: { minChapters: 0, maxChapters: 1, pricingMode: "MONTHLY", previewMin: 0, previewMax: 1, placement: "PROFILE_ORBIT" },
  EXPERIENCE: { minChapters: 1, maxChapters: null, pricingMode: "ONE_TIME", previewMin: 0, previewMax: 0, placement: "PROFILE_EXPERIENCES" },
};
