export const STORY_QUICK_REACTIONS = ["\uD83D\uDC41\uFE0F", "\u2764\uFE0F", "\uD83D\uDD25", "\uD83E\uDD79", "\uD83D\uDE02", "\uD83E\uDD1D"];
export const STORY_REACTIONS = [...STORY_QUICK_REACTIONS, "\uD83D\uDC4F", "\uD83D\uDE2E", "\uD83D\uDE0D", "\uD83D\uDE22", "\u{1FAC2}", "\uD83D\uDCAA", "\uD83D\uDE4F", "\uD83D\uDCAF", "\u2728"];
const LEGACY_STORY_REACTIONS = ["\uD83E\uDD17"];
export const isStoryReaction = (value) => [...STORY_REACTIONS, ...LEGACY_STORY_REACTIONS].some((emoji) => emoji.replace(/\uFE0F/g, "") === String(value).replace(/\uFE0F/g, ""));
