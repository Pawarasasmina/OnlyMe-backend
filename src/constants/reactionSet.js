export const GLOBAL_REACTION_SET = ["👁", "❤️", "🔥", "🥹", "😂", "🤝", "👏", "😮", "😍", "😢", "🫂", "💪", "🙏", "💯", "✨"];

export const normalizeReactionEmoji = value => String(value || "").replace(/[\uFE0E\uFE0F]/g, "");

export const isGlobalReaction = value => {
  const normalized = normalizeReactionEmoji(value);
  return GLOBAL_REACTION_SET.some(emoji => normalizeReactionEmoji(emoji) === normalized);
};

