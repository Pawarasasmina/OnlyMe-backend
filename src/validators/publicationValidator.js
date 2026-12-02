import crypto from "node:crypto";
import ApiError from "../utils/ApiError.js";

const RICH_TEXT_COLORS = ["#ffffff", "#f6e85f", "#c7ff5f", "#6ecf97", "#9ccbff", "#b8a7ff", "#ff78b6", "#ff8a55", "#111820"];
const MUTED_TEXT_COLORS = ["#9aa3ad", "#9b8f3a", "#6f8d44", "#4b8662", "#5d7896", "#675a9a", "#914870", "#9a5b3e", "#242b35"];
const RICH_TEXT_ALLOWED_COLORS = new Set([...RICH_TEXT_COLORS, ...MUTED_TEXT_COLORS]);

function richTextRanges(value, textLength) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 50) throw new ApiError(400, "Text formatting must contain up to 50 ranges");
  return value.map((range) => {
    const start = Number(range?.start); const end = Number(range?.end);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > textLength) throw new ApiError(400, "Text formatting range is invalid");
    const item = { start, end };
    for (const key of ["color", "backgroundColor"]) if (range?.[key] != null) { const color = String(range[key]).toLowerCase(); if (!RICH_TEXT_ALLOWED_COLORS.has(color)) throw new ApiError(400, "Text formatting color is unsupported"); item[key] = color; }
    if (range?.bold === true) item.bold = true;
    if (range?.italic === true) item.italic = true;
    if (range?.size != null) { if (!["SMALL", "LARGE"].includes(range.size)) throw new ApiError(400, "Text formatting size is unsupported"); item.size = range.size; }
    if (Object.keys(item).length === 2) throw new ApiError(400, "Text formatting range has no style");
    return item;
  });
}
import { BLOCK_TYPES, KIND_RULES, PLANET_MARKER_COLORS, PREMIUM_PRICE_PRESETS, PUBLICATION_KINDS, PUBLICATION_LIMITS, PUBLICATION_VISIBILITIES, SEEN_CATEGORIES, TEXT_BLOCK_TYPES } from "../constants/publicationConstants.js";

const text = (value, max, name, required = false) => { const result = typeof value === "string" ? value.trim() : ""; if (required && !result) throw new ApiError(400, `${name} is required`); if (result.length > max) throw new ApiError(400, `${name} cannot exceed ${max} characters`); return result; };
const safeUrl = (value) => { try { const url = new URL(String(value)); if (!["http:", "https:"].includes(url.protocol)) throw new Error(); return url.toString(); } catch { throw new ApiError(400, "Links must use http or https"); } };
const objectId = (value, name) => { const result = String(value || "").trim(); if (!result) return null; if (!/^[a-f\d]{24}$/i.test(result)) throw new ApiError(400, `${name} must be a valid ID`); return result; };
const seenCategory = (value) => { const result = text(value, PUBLICATION_LIMITS.category, "Category"); if (!result) return result; if (!SEEN_CATEGORIES.includes(result)) throw new ApiError(400, "Choose a valid Seen category"); return result; };
const visibility = (value) => { const result = String(value || "PUBLIC").trim().toUpperCase(); if (!PUBLICATION_VISIBILITIES.includes(result)) throw new ApiError(400, "Unsupported visibility"); return result; };

export function derivedPublicationPolicy(kind) {
  if (!PUBLICATION_KINDS.includes(kind)) throw new ApiError(400, "Unsupported publication kind");
  return kind === "SEEN" ? { previewPolicy: "ONE_CHAPTER", placement: "SEEN" } : kind === "WORLD" ? { pricing: { mode: "FREE", starsAmount: null, presetId: null }, previewPolicy: "ALL_FREE", placement: "PROFILE_ORBIT" } : { previewPolicy: "ONE_CHAPTER", placement: kind === "EXPERIENCE" ? "PROFILE_EXPERIENCES" : "PROFILE_ORBIT" };
}

export function normalizePublicationDraft(payload = {}, { partial = false, kind = "" } = {}) {
  for (const field of ["status", "creator", "submittedSnapshot", "publishedSnapshot", "submittedVersion", "publishedVersion", "reviewedBy", "internalModerationNote", "placement", "shareToken"]) if (Object.hasOwn(payload, field)) throw new ApiError(400, `${field} cannot be changed`);
  const result = {};
  if (!partial || Object.hasOwn(payload, "kind")) {
    if (!PUBLICATION_KINDS.includes(payload.kind)) throw new ApiError(400, "Unsupported publication kind");
    if (!partial && payload.kind === "WORLD") throw new ApiError(400, "New Worlds use monthly subscriptions. Create a Premium World instead.");
    if (!partial && payload.kind === "EXPERIENCE") throw new ApiError(400, "Experiences have been replaced by Paid Seens.");
    result.kind = payload.kind;
  }
  for (const [field, max] of [["title", PUBLICATION_LIMITS.title], ["summary", PUBLICATION_LIMITS.summary], ["description", PUBLICATION_LIMITS.description]]) if (!partial || Object.hasOwn(payload, field)) result[field] = text(payload[field], max, field);
  if (!partial || Object.hasOwn(payload, "category")) result.category = (payload.kind || result.kind || kind) === "SEEN" ? seenCategory(payload.category) : text(payload.category, PUBLICATION_LIMITS.category, "Category");
  if (!partial || Object.hasOwn(payload, "visibility")) result.visibility = visibility(payload.visibility);
  if (Object.hasOwn(payload, "seriesId") || Object.hasOwn(payload, "series")) result.series = objectId(payload.seriesId || payload.series, "seriesId");
  if (!partial || Object.hasOwn(payload, "tags")) { if (!Array.isArray(payload.tags || [])) throw new ApiError(400, "Tags must be an array"); result.tags = [...new Set((payload.tags || []).map((tag) => text(tag, PUBLICATION_LIMITS.tag, "tag").toLowerCase()).filter(Boolean))]; if (result.tags.length > PUBLICATION_LIMITS.tags) throw new ApiError(400, "Too many tags"); }
  if (Object.hasOwn(payload, "pricing")) {
    const publicationKind = payload.kind || result.kind || kind;
    if (publicationKind === "SEEN") {
      const mode = payload.pricing?.mode;
      const amount = payload.pricing?.starsAmount;
      if (mode === "FREE" && amount != null) throw new ApiError(400, "Free Seens cannot charge Stars");
      if (mode === "ONE_TIME" && (!Number.isSafeInteger(amount) || amount < 10)) throw new ApiError(400, "Paid Seen price must be at least 10 Stars");
      if (!["FREE", "ONE_TIME"].includes(mode)) throw new ApiError(400, "Choose Free or Paid for this Seen");
    }
    if (publicationKind === "EXPERIENCE" && (payload.pricing?.mode !== "ONE_TIME" || !Number.isSafeInteger(payload.pricing?.starsAmount) || payload.pricing.starsAmount < 10)) throw new ApiError(400, "Experience price must be at least 10 Stars");
    result.pricing = payload.pricing;
  }
  if (Object.hasOwn(payload, "commentsEnabled")) result.commentsEnabled = payload.commentsEnabled !== false;
  if (Object.hasOwn(payload, "firstMonthOfferEnabled")) result.firstMonthOfferEnabled = payload.firstMonthOfferEnabled === true;
  if (Object.hasOwn(payload, "includedInWorld")) result.includedInWorld = Boolean(payload.includedInWorld);
  if (Object.hasOwn(payload, "experiencePath")) result.experiencePath = text(payload.experiencePath, PUBLICATION_LIMITS.summary, "Experience path");
  if (Object.hasOwn(payload, "experienceLocation")) result.experienceLocation = text(payload.experienceLocation, 120, "Experience location");
  if (Object.hasOwn(payload, "allowDownload")) result.allowDownload = Boolean(payload.allowDownload);
  if (Object.hasOwn(payload, "ownerWelcomeNote")) result.ownerWelcomeNote = text(payload.ownerWelcomeNote, 500, "Owner welcome note");
  if (Object.hasOwn(payload, "captionsEnabled")) result.captionsEnabled = payload.captionsEnabled !== false;
  if (Object.hasOwn(payload, "taggedPeople")) {
    if (!Array.isArray(payload.taggedPeople || [])) throw new ApiError(400, "Tagged people must be an array");
    result.taggedPeople = [...new Set((payload.taggedPeople || []).map((id) => objectId(id, "tagged person")))].filter(Boolean);
    if (result.taggedPeople.length > 5) throw new ApiError(400, "Choose up to 5 people");
  }
  if (Object.hasOwn(payload, "planet")) result.planet = { emoji: text(payload.planet?.emoji, 16, "planet emoji"), faceEmoji: text(payload.planet?.faceEmoji, 16, "planet face emoji"), accent: text(payload.planet?.accent, 40, "planet accent") };
  if (Object.hasOwn(payload, "replyToSeenId") || Object.hasOwn(payload, "replyToSeen")) result.replyToSeen = objectId(payload.replyToSeenId || payload.replyToSeen, "replyToSeenId");
  return result;
}

export function normalizeBlocks(blocks = []) {
  if (!Array.isArray(blocks)) throw new ApiError(400, "Blocks must be an array");
  const ids = new Set(); let textualCharacters = 0;
  const normalized = blocks.map((block, order) => {
    if (!BLOCK_TYPES.includes(block.type)) throw new ApiError(400, "Unsupported block type");
    const id = text(block.id, 80, "Block ID") || crypto.randomUUID(); if (ids.has(id)) throw new ApiError(400, "Block IDs must be unique"); ids.add(id);
    const item = { id, type: block.type, order };
    if (TEXT_BLOCK_TYPES.includes(block.type)) { item.text = text(block.text, PUBLICATION_LIMITS.chapterText, "Block text", true); textualCharacters += item.text.length; if (block.type === "TEXT" && block.metadata?.richTextRanges != null) { const ranges = richTextRanges(block.metadata.richTextRanges, item.text.length); if (ranges.length) item.metadata = { richTextRanges: ranges }; } else if (block.type === "HIGHLIGHT") { const color = String(block.metadata?.color || "ICE_BLUE").toUpperCase(); if (!PLANET_MARKER_COLORS.includes(color)) throw new ApiError(400, "Marker color must use one of the six brand colors"); item.metadata = { color }; } else if (block.type === "KEY_POINT" && block.metadata?.location) { item.metadata = { location: { label: text(block.metadata.location.label, PUBLICATION_LIMITS.blockLabel, "Location", true) } }; } }
    if (block.type === "LINK") { item.url = safeUrl(block.url); item.label = text(block.label, PUBLICATION_LIMITS.blockLabel, "Link label", true); textualCharacters += item.label.length; }
    if (block.type === "LIST") {
      const rawItems = Array.isArray(block.metadata?.listItems) ? block.metadata.listItems : Array.isArray(block.metadata?.items) ? block.metadata.items : String(block.text || "").split("\n");
      const items = rawItems.map((option) => text(option, 120, "List item", true));
      if (items.length < 1 || items.length > 12) throw new ApiError(400, "Lists require 1 to 12 items");
      item.text = items.join("\n");
      item.metadata = { listItems: items };
      textualCharacters += items.join("").length;
    }
    if (block.type === "POLL") {
      const question = text(block.metadata?.question, 180, "Poll question", true);
      if (!Array.isArray(block.metadata?.options)) throw new ApiError(400, "Poll options must be an array");
      const options = block.metadata.options.map((option) => text(option, 80, "Poll option", true));
      if (options.length < 2 || options.length > 4) throw new ApiError(400, "Polls require 2 to 4 options");
      if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) throw new ApiError(400, "Poll options must be unique");
      const resultsVisibility = String(block.metadata?.resultsVisibility || "SUBSCRIBERS").toUpperCase();
      if (!["SUBSCRIBERS", "CREATOR"].includes(resultsVisibility)) throw new ApiError(400, "Poll result visibility must be subscribers or creator only");
      item.metadata = { question, options, resultsVisibility };
      textualCharacters += question.length + options.join("").length;
    }
    if (["IMAGE", "VIDEO", "AUDIO", "VOICE"].includes(block.type)) {
      if (!block.media?.assetId) throw new ApiError(400, "Verified media is required");
      item.media = block.media;
      const metadata = {};
      if (block.metadata?.storyPreview) Object.assign(metadata, { label: text(block.metadata.label, PUBLICATION_LIMITS.blockLabel, "Story preview label"), storyPreview: true });
      if (block.type === "IMAGE") {
        const overlayText = text(block.metadata?.overlayText, 180, "Image overlay text");
        const overlayColor = text(block.metadata?.overlayColor, 40, "Image overlay color");
        const overlayFillColor = text(block.metadata?.overlayFillColor, 40, "Image overlay fill color");
        if (overlayText) metadata.overlayText = overlayText;
        if (overlayColor) metadata.overlayColor = overlayColor;
        if (overlayFillColor) metadata.overlayFillColor = overlayFillColor;
      }
      const transcript = text(block.metadata?.transcript, PUBLICATION_LIMITS.chapterText, "Voice transcript");
      if (transcript && ["AUDIO", "VOICE"].includes(block.type)) {
        metadata.transcript = transcript;
        const confidence = Number(block.metadata?.transcriptConfidence);
        if (Number.isFinite(confidence)) metadata.transcriptConfidence = confidence;
        const language = text(block.metadata?.transcriptLanguage, 40, "Transcript language");
        const provider = text(block.metadata?.transcriptProvider, 40, "Transcript provider");
        if (language) metadata.transcriptLanguage = language;
        if (provider) metadata.transcriptProvider = provider;
      }
      if (Object.keys(metadata).length) item.metadata = metadata;
    }
    return item;
  });
  if (textualCharacters > PUBLICATION_LIMITS.chapterText) throw new ApiError(400, "Chapter text cannot exceed 2000 characters");
  return normalized;
}

export function normalizeChapter(payload = {}) { return { title: text(payload.title, PUBLICATION_LIMITS.chapterTitle, "Chapter title", true), blocks: normalizeBlocks(payload.blocks || []), isPreview: Boolean(payload.isPreview), worldBonus: Boolean(payload.worldBonus), releaseMode: payload.releaseMode === "SCHEDULED" ? "SCHEDULED" : "IMMEDIATE", releaseAt: payload.releaseMode === "SCHEDULED" ? new Date(payload.releaseAt) : null }; }

export function assertCompletePublication(publication, chapters) {
  const policy = derivedPublicationPolicy(publication.kind); const rules = KIND_RULES[publication.kind];
  text(publication.title, PUBLICATION_LIMITS.title, "Title", true); text(publication.summary || publication.description, PUBLICATION_LIMITS.summary, "Description", publication.kind !== "SEEN"); if (!["WORLD", "PREMIUM_WORLD"].includes(publication.kind)) text(publication.category, PUBLICATION_LIMITS.category, "Category", true);
  if (publication.kind === "SEEN") { seenCategory(publication.category); visibility(publication.visibility); }
  const optionalSeenCover = publication.kind === "SEEN";
  if (!optionalSeenCover && !publication.coverMedia?.assetId) throw new ApiError(400, "A verified cover image is required");
  if (chapters.length < rules.minChapters || (rules.maxChapters && chapters.length > rules.maxChapters)) throw new ApiError(400, rules.maxChapters ? `${publication.kind} requires ${rules.minChapters}-${rules.maxChapters} chapters` : `${publication.kind} requires at least ${rules.minChapters} chapters`);
  chapters.forEach((chapter) => normalizeChapter(chapter));
  const previews = chapters.filter((chapter) => chapter.isPreview).length;
  if (publication.kind === "SEEN") {
    const paid = publication.pricing?.mode === "ONE_TIME";
    if (paid && publication.visibility === "WORLD_MEMBERS") throw new ApiError(400, "World members audience is available only for Free Seens");
    if (paid && chapters.some((chapter) => chapter.worldBonus)) throw new ApiError(400, "World-only chapters are available only in Free Seens");
    if (!paid && (publication.pricing?.mode !== "FREE" || publication.pricing?.starsAmount != null)) throw new ApiError(400, "Free Seens cannot charge Stars");
    if (paid && (!Number.isSafeInteger(publication.pricing?.starsAmount) || publication.pricing.starsAmount < 10)) throw new ApiError(400, "Paid Seen price must be at least 10 Stars");
    const max = paid ? 10 : 5;
    if (chapters.length > max) throw new ApiError(400, `${paid ? "Paid" : "Free"} Seen supports at most ${max} chapters`);
    if (paid && previews < 1) throw new ApiError(400, "A Paid Seen must keep at least one free preview chapter");
    if (!paid && previews !== chapters.length) throw new ApiError(400, "Every Free Seen chapter must be public");
  }
  if (publication.kind === "WORLD") { if (publication.pricing?.mode !== "FREE" || publication.pricing?.starsAmount != null) throw new ApiError(400, "Free Worlds cannot charge Stars"); if (previews !== chapters.length) throw new ApiError(400, "Every free World chapter must be open"); }
  if (publication.kind === "PREMIUM_WORLD") { if (publication.pricing?.mode !== "MONTHLY" || !PREMIUM_PRICE_PRESETS.includes(publication.pricing?.starsAmount)) throw new ApiError(400, "Choose a supported creator residency price"); if (chapters.length && (previews !== chapters.length || !chapters[0]?.isPreview)) throw new ApiError(400, "World story previews must remain visible before subscription"); }
  if (publication.kind === "EXPERIENCE") { if (publication.pricing?.mode !== "ONE_TIME" || !Number.isSafeInteger(publication.pricing?.starsAmount) || publication.pricing.starsAmount < 10) throw new ApiError(400, "Experience price must be at least 10 Stars"); if (previews !== 0) throw new ApiError(400, "Premium Experience chapters unlock only after purchase"); }
  return policy;
}
