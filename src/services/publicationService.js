import crypto from "node:crypto";
import { applyNewCreatorReview } from "./reachLimitService.js";
import mongoose from "mongoose";
import Chapter from "../models/Chapter.js";
import Publication from "../models/Publication.js";
import PublicationSeries from "../models/PublicationSeries.js";
import PublicationReviewHistory from "../models/PublicationReviewHistory.js";
import User from "../models/User.js";
import { notifyAddedChapters } from "./publicationUpdateNotificationService.js";
import { EDITABLE_PUBLICATION_STATUSES } from "../constants/publicationConstants.js";
import { assertCompletePublication, derivedPublicationPolicy, normalizeChapter, normalizePublicationDraft } from "../validators/publicationValidator.js";
import { validateEntityRefs } from "./contentEntityService.js";
import { verifyPublicationAsset } from "./publicationMediaStorageService.js";
import { assertCreatorCanMonetize } from "./monetizationEligibilityService.js";
import ApiError from "../utils/ApiError.js";
import { withTransactionFallback } from "./mongoTransactionService.js";
import { grantAiSeenPublishBonus } from "./aiSeenService.js";

const history = async (publication, action, previousStatus, transitionId = crypto.randomUUID(), session = null) => { const [entry] = await PublicationReviewHistory.create([{ publication: publication._id, creator: publication.creator, action, previousStatus, newStatus: publication.status, revisionVersion: publication.draftVersion, transitionId }], session ? { session } : {}); return entry; };
const ensureId = (id) => { if (!mongoose.isValidObjectId(id)) throw new ApiError(400, "Invalid publication ID"); };
const editable = async (creatorId, id) => { ensureId(id); const publication = await Publication.findOne({ _id: id, creator: creatorId }).select("+submittedSnapshot +shareToken"); if (!publication) throw new ApiError(404, "Publication not found"); const archivedExperience = publication.kind === "EXPERIENCE" && publication.status === "ARCHIVED"; if (!EDITABLE_PUBLICATION_STATUSES.includes(publication.status) && !archivedExperience) throw new ApiError(409, "Publication is not editable"); return publication; };
const expectedVersion = (payload) => { if (!Number.isSafeInteger(payload.statusVersion)) throw new ApiError(400, "statusVersion is required"); return payload.statusVersion; };
const metadataSnapshot = (publication) => ({ kind: publication.kind, title: publication.title, summary: publication.summary, description: publication.description, category: publication.category, tags: publication.tags, series: publication.series || null, visibility: publication.visibility || "PUBLIC", coverMedia: publication.coverMedia, introMedia: publication.introMedia, entityRefs: publication.entityRefs || [], replyToSeen: publication.replyToSeen, planet: publication.planet, pricing: publication.pricing, pricingLastChangedAt: publication.pricingLastChangedAt || null, priceHistory: publication.priceHistory || [], previewPolicy: publication.previewPolicy, includedInWorld: Boolean(publication.includedInWorld), includedExperienceIds: publication.includedExperienceIds || [], worldSeatCapacity: publication.worldSeatCapacity ?? null, worldFoundingCapacity: publication.worldFoundingCapacity, worldWaveSize: publication.worldWaveSize, commentsEnabled: publication.commentsEnabled !== false, firstMonthOfferEnabled: Boolean(publication.firstMonthOfferEnabled), memberPriceLocked: publication.memberPriceLocked !== false, directAccessIncluded: publication.directAccessIncluded !== false, directAccessIncludedReplies: publication.directAccessIncludedReplies ?? 1, worldModerators: publication.worldModerators || [], experiencePath: publication.experiencePath || "", experienceLocation: publication.experienceLocation || "", allowDownload: Boolean(publication.allowDownload), ownerWelcomeNote: publication.ownerWelcomeNote || "", captionsEnabled: publication.captionsEnabled !== false, taggedPeople: publication.taggedPeople || [] });
const chapterSnapshot = (chapter) => ({ stableChapterId: chapter.stableChapterId, order: chapter.order, title: chapter.title, blocks: chapter.blocks.map((block) => plain(block)), isPreview: chapter.isPreview, worldBonus: Boolean(chapter.worldBonus), releaseMode: chapter.releaseMode, releaseAt: chapter.releaseAt, draftVersion: chapter.draftVersion });
const plain = (value) => typeof value?.toObject === "function" ? value.toObject() : value;
async function secureShareToken() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const token = crypto.randomBytes(24).toString("base64url");
    if (!await Publication.exists({ shareToken: token })) return token;
  }
  throw new ApiError(500, "Unable to create a secure share link");
}
async function validateSeriesOwner(creatorId, seriesId, kind = "SEEN") {
  if (!seriesId) return null;
  if (kind !== "SEEN") throw new ApiError(400, "Series can only be assigned to Seens");
  const series = await PublicationSeries.findOne({ _id: seriesId, creator: creatorId, archivedAt: null }).select("_id").lean();
  if (!series) throw new ApiError(400, "Choose one of your Series");
  return series._id;
}

async function validateTaggedPeople(creatorId, people = [], kind = "SEEN") {
  if (!people.length) return [];
  if (kind !== "SEEN") throw new ApiError(400, "People can only be tagged in a Seen");
  if (people.some((id) => String(id) === String(creatorId))) throw new ApiError(400, "You cannot tag yourself");
  const count = await User.countDocuments({ _id: { $in: people }, role: { $in: ["fan", "creator"] }, status: "active" });
  if (count !== people.length) throw new ApiError(400, "One or more tagged people are unavailable");
  return people;
}

async function createWithSlot(creatorId, normalized, slot) { return withTransactionFallback(async (session) => { const policy = derivedPublicationPolicy(normalized.kind); const pricing = policy.pricing || normalized.pricing; const [publication] = await Publication.create([{ creator: creatorId, ...normalized, pricing, previewPolicy: policy.previewPolicy, planet: normalized.kind === "SEEN" ? { slot: null } : { ...normalized.planet, slot }, status: "DRAFT" }], session ? { session } : {}); await history(publication, "DRAFT_CREATED", "DRAFT", crypto.randomUUID(), session); return publication; }); }
export async function createPublicationDraft(creatorId, payload) {
  const normalized = normalizePublicationDraft(payload);
  if (normalized.kind === "EXPERIENCE") throw new ApiError(410, "Experiences have been replaced by Paid Seens");
  normalized.entityRefs = await validateEntityRefs(payload.entityRefs); if (normalized.kind !== "SEEN") { delete normalized.visibility; delete normalized.series; delete normalized.taggedPeople; } else { normalized.series = await validateSeriesOwner(creatorId, normalized.series, normalized.kind); normalized.taggedPeople = await validateTaggedPeople(creatorId, normalized.taggedPeople, normalized.kind); } if (normalized.kind === "SEEN") {
    const draftFilter = { creator: creatorId, kind: "SEEN", status: "DRAFT" };
    const draftCount = await Publication.countDocuments(draftFilter);
    if (draftCount >= 3) {
      const oldestDraft = await Publication.findOneAndUpdate(
        draftFilter,
        { $set: { status: "REMOVED", series: null, archivedAt: new Date(), isPinned: false }, $inc: { statusVersion: 1 } },
        { new: true, sort: { updatedAt: 1, createdAt: 1, _id: 1 } },
      );
      if (!oldestDraft) throw new ApiError(409, "Seen drafts changed while creating the new draft. Please try again.");
      await history(oldestDraft, "REMOVED", "DRAFT");
    }
    for (const seenDraftSlot of [1, 2, 3]) {
      try { return await createWithSlot(creatorId, { ...normalized, seenDraftSlot }, null); }
      catch (error) { if (error.code !== 11000) throw error; }
    }
    throw new ApiError(409, "You can save up to 3 Seen drafts. Publish or remove one before saving another.");
  }
  const slots = normalized.kind === "PREMIUM_WORLD" ? ["PREMIUM"] : ["WORLD_1", "WORLD_2"];
  for (const slot of slots) { try { return await createWithSlot(creatorId, normalized, slot); } catch (error) { if (error.code !== 11000) throw error; } }
  throw new ApiError(409, normalized.kind === "WORLD" ? "A creator may have at most two active Worlds" : "A creator may have at most one active Premium World");
}

export async function updatePublicationDraft(creatorId, id, payload) { const current = await editable(creatorId, id); const version = expectedVersion(payload); if(current.statusVersion!==version)throw new ApiError(409,"Publication changed while editing");const normalized = normalizePublicationDraft(payload, { partial: true, kind: current.kind }); delete normalized.kind; if (current.kind !== "SEEN") { delete normalized.visibility; delete normalized.series; delete normalized.taggedPeople; } else { if (normalized.pricing?.mode && normalized.pricing.mode !== current.pricing?.mode) throw new ApiError(409, "Free and Paid Seen types cannot be changed after creation"); if (Object.hasOwn(normalized, "series")) normalized.series = await validateSeriesOwner(creatorId, normalized.series, current.kind); if (Object.hasOwn(normalized, "taggedPeople")) normalized.taggedPeople = await validateTaggedPeople(creatorId, normalized.taggedPeople, current.kind); } if (Object.hasOwn(payload, "entityRefs")) normalized.entityRefs = await validateEntityRefs(payload.entityRefs); if (normalized.planet) { normalized["planet.emoji"] = normalized.planet.emoji; normalized["planet.faceEmoji"] = normalized.planet.faceEmoji; normalized["planet.accent"] = normalized.planet.accent; delete normalized.planet; }const read=(object,path)=>path.split(".").reduce((value,key)=>value?.[key],object),same=(left,right)=>JSON.stringify(left??null)===JSON.stringify(right??null);if(Object.entries(normalized).every(([key,value])=>same(read(current,key),value)))return current;const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, status: current.status, statusVersion: version }, { $set: normalized, $inc: { statusVersion: 1, draftVersion: 1 } }, { new: true, runValidators: true }); if (!updated) throw new ApiError(409, "Publication changed while editing"); return updated; }

async function trustedChapter(payload, context) { const normalized = normalizeChapter(payload); const publication = await Publication.findById(context.publicationId).select("kind pricing").lean(); if (normalized.worldBonus && !(publication?.kind === "SEEN" && publication.pricing?.mode === "FREE")) throw new ApiError(400, "World-only chapters are available only in Free Seens"); normalized.blocks = await Promise.all(normalized.blocks.map(async (block) => { if (!block.media) return block; const media = await verifyPublicationAsset({ assetId: block.media.assetId, mediaType: block.type, blockId: block.id, ...context }); if (block.type === "VIDEO") { const duration = Number(media.duration) || 0; const limit = publication?.kind === "SEEN" ? (publication.pricing?.mode === "ONE_TIME" ? 120 : 60) : ["WORLD", "PREMIUM_WORLD"].includes(publication?.kind) ? 120 : publication?.kind === "EXPERIENCE" ? 30 : 0; if (limit && duration > limit + 0.1) throw new ApiError(400, `${publication.kind === "SEEN" && limit === 60 ? "Free Seen" : publication.kind === "SEEN" ? "Paid Seen" : publication.kind === "EXPERIENCE" ? "Experience preview" : "World chapter"} videos must be ${limit} seconds or shorter`); } return { ...block, media }; })); return normalized; }
const seenPreviewForOrder = (publication, order) => publication.kind === "SEEN"
  ? publication.pricing?.mode !== "ONE_TIME" ? true : null
  : null;
export async function addChapter(creatorId, id, payload) { const publication = await editable(creatorId, id); const version = expectedVersion(payload); const stableChapterId = crypto.randomUUID(); const count = await Chapter.countDocuments({ publication: id }); const maxChapters = publication.kind === "EXPERIENCE" ? null : publication.kind === "WORLD" ? 7 : publication.kind === "SEEN" && publication.pricing?.mode === "ONE_TIME" ? 10 : 5; if (maxChapters && count >= maxChapters) throw new ApiError(409, `This publication may have at most ${maxChapters} chapters`); const normalized = await trustedChapter(payload, { creatorId, publicationId: id, chapterId: stableChapterId }); const seenPreview = seenPreviewForOrder(publication, count); if (seenPreview !== null) normalized.isPreview = seenPreview; else if (publication.kind === "SEEN" && publication.pricing?.mode === "ONE_TIME" && count === 0) normalized.isPreview = true; const chapter = await Chapter.create({ publication: id, stableChapterId, order: count, ...normalized }); const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, statusVersion: version, status: publication.status }, { $inc: { statusVersion: 1, draftVersion: 1 } }, { new: true }); if (!updated) { await Chapter.deleteOne({ _id: chapter._id }); throw new ApiError(409, "Publication changed while adding a chapter"); } await history(updated, "CHAPTER_ADDED", publication.status); return chapter; }
export async function updateChapter(creatorId, id, chapterId, payload) { const publication = await editable(creatorId, id); const version = expectedVersion(payload);if(publication.statusVersion!==version)throw new ApiError(409,"Publication changed while editing a chapter"); const chapter = await Chapter.findOne({ publication: id, stableChapterId: chapterId }); if (!chapter) throw new ApiError(404, "Chapter not found"); const normalized = await trustedChapter(payload, { creatorId, publicationId: id, chapterId }); normalized.worldBonus = Object.hasOwn(payload, "worldBonus") ? Boolean(payload.worldBonus) : Boolean(chapter.worldBonus); const seenPreview = seenPreviewForOrder(publication, chapter.order); if (seenPreview !== null) normalized.isPreview = seenPreview; if (publication.kind === "SEEN" && publication.pricing?.mode === "ONE_TIME" && chapter.isPreview && !normalized.isPreview && !await Chapter.exists({ publication: id, stableChapterId: { $ne: chapterId }, isPreview: true })) throw new ApiError(400, "A Paid Seen must keep at least one free preview chapter");const comparable=value=>JSON.parse(JSON.stringify(value)),current={title:chapter.title,blocks:comparable(chapter.blocks),isPreview:chapter.isPreview,worldBonus:Boolean(chapter.worldBonus),releaseMode:chapter.releaseMode,releaseAt:chapter.releaseAt||null},next={title:normalized.title,blocks:comparable(normalized.blocks),isPreview:normalized.isPreview,worldBonus:Boolean(normalized.worldBonus),releaseMode:normalized.releaseMode,releaseAt:normalized.releaseAt||null};if(JSON.stringify(current)===JSON.stringify(next))return chapter;const updatedPublication = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, status: publication.status, statusVersion: version }, { $inc: { statusVersion: 1, draftVersion: 1 } }, { new: true }); if (!updatedPublication) throw new ApiError(409, "Publication changed while editing a chapter"); Object.assign(chapter, normalized); chapter.draftVersion += 1; await chapter.save(); return chapter; }
export async function removeChapter(creatorId, id, chapterId, payload) { const publication = await editable(creatorId, id); const version = expectedVersion(payload); const chapter = await Chapter.findOne({ publication: id, stableChapterId: chapterId }); if (!chapter) throw new ApiError(404, "Chapter not found"); const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, status: publication.status, statusVersion: version }, { $inc: { statusVersion: 1, draftVersion: 1 } }, { new: true }); if (!updated) throw new ApiError(409, "Publication changed while removing a chapter"); await Chapter.deleteOne({ _id: chapter._id }); const remaining = await Chapter.find({ publication: id }).sort({ order: 1 }); const promoteFirstPaidChapter = publication.kind === "SEEN" && publication.pricing?.mode === "ONE_TIME" && remaining.length > 0 && !remaining.some((item) => item.isPreview); await Promise.all(remaining.map((item, order) => { const seenPreview = seenPreviewForOrder(publication, order); return Chapter.updateOne({ _id: item._id }, { $set: { order, ...(seenPreview !== null ? { isPreview: seenPreview } : promoteFirstPaidChapter && order === 0 ? { isPreview: true } : ["PREMIUM_WORLD", "EXPERIENCE"].includes(publication.kind) ? { isPreview: order === 0 } : publication.kind === "WORLD" ? { isPreview: true } : {}) } }); })); await history(updated, "CHAPTER_REMOVED", publication.status); return updated; }
export async function reorderChapters(creatorId, id, payload) { const publication = await editable(creatorId, id); const version = expectedVersion(payload); if (!Array.isArray(payload.chapterIds)) throw new ApiError(400, "chapterIds is required"); const chapters = await Chapter.find({ publication: id }); const currentIds = chapters.map((item) => item.stableChapterId).sort(); if (payload.chapterIds.length !== currentIds.length || [...payload.chapterIds].sort().some((value, index) => value !== currentIds[index])) throw new ApiError(400, "Chapter order must contain every chapter exactly once"); const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, status: publication.status, statusVersion: version }, { $inc: { statusVersion: 1, draftVersion: 1 } }, { new: true }); if (!updated) throw new ApiError(409, "Publication changed while reordering"); await Promise.all(chapters.map((chapter) => Chapter.updateOne({ _id: chapter._id }, { $set: { order: payload.chapterIds.indexOf(chapter.stableChapterId) + 1000 } }))); await Promise.all(chapters.map((chapter) => { const order = payload.chapterIds.indexOf(chapter.stableChapterId); const seenPreview = seenPreviewForOrder(publication, order); return Chapter.updateOne({ _id: chapter._id }, { $set: { order, ...(seenPreview === null ? {} : { isPreview: seenPreview }) } }); })); await history(updated, "CHAPTERS_REORDERED", publication.status); return updated; }

async function submit(creatorId, id, expectedStatus, action, version) { const publication = await editable(creatorId, id); if (publication.status !== expectedStatus) throw new ApiError(409, `Publication must be ${expectedStatus}`); if (publication.kind === "SEEN") await validateSeriesOwner(creatorId, publication.series, publication.kind); const chapters = await Chapter.find({ publication: id }).sort({ order: 1 }).lean(); assertCompletePublication(publication, chapters); const now = new Date(); const snapshot = { version: publication.draftVersion, metadata: metadataSnapshot(publication), chapters: chapters.map(chapterSnapshot), frozenAt: now }; const transitionId = crypto.randomUUID(); const reviewRequired = ["WORLD", "PREMIUM_WORLD"].includes(publication.kind) || (publication.kind === "SEEN" && publication.pricing?.mode === "ONE_TIME"); const publishImmediately = !reviewRequired; const set = { status: publishImmediately ? "PUBLISHED" : "PENDING_REVIEW", submittedSnapshot: snapshot, submittedVersion: publication.draftVersion, submittedAt: now, creatorVisibleFeedback: "", lastTransitionId: transitionId }; if (publication.kind === "SEEN" && publication.visibility === "LINK_ONLY" && !publication.shareToken) set.shareToken = await secureShareToken(); if (publishImmediately) Object.assign(set, { publishedAt: now, publishedVersion: publication.draftVersion, publishedSnapshot: snapshot }); const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, status: expectedStatus, statusVersion: version }, { $set: set, $inc: { statusVersion: 1 } }, { new: true }).select("+submittedSnapshot +shareToken").populate("series", "name"); if (!updated) throw new ApiError(409, "Publication changed or was already submitted"); await history(updated, action, expectedStatus, transitionId); if (publishImmediately) await notifyAddedChapters(publication, updated); if (publishImmediately && updated.kind === "SEEN" && updated.aiAssistance?.generated) { const quota = await grantAiSeenPublishBonus(creatorId, updated._id, now); updated.$locals.aiBonusGranted = quota?.bonusGranted === true; } return updated; }
async function requireSellerEligibilityForPublication(creatorId, id) {
  const publication = await Publication.findOne({ _id: id, creator: creatorId }).select("kind pricing").lean();
  const monetized = publication?.kind === "PREMIUM_WORLD" || publication?.kind === "EXPERIENCE" || (publication?.kind === "SEEN" && publication?.pricing?.mode === "ONE_TIME");
  if (monetized) await assertCreatorCanMonetize(creatorId);
}
export const submitPublication = async (creatorId, id, payload) => { await requireSellerEligibilityForPublication(creatorId, id); const publication = await submit(creatorId, id, "DRAFT", "SUBMITTED", expectedVersion(payload)); void applyNewCreatorReview(publication); /* B3 */ return publication; };
export const resubmitPublication = async (creatorId, id, payload) => { await requireSellerEligibilityForPublication(creatorId, id); return submit(creatorId, id, "CHANGES_REQUESTED", "RESUBMITTED", expectedVersion(payload)); };
export async function startPublishedRevision(creatorId, id, payload) {
  ensureId(id);
  const version = expectedVersion(payload);
  const current = await Publication.findOne({ _id: id, creator: creatorId, statusVersion: version }).select("status publishedSnapshot");
  if (!current || !["PUBLISHED", "PENDING_REVIEW"].includes(current.status))
    throw new ApiError(409, "Publication changed or is not available for editing");
  if (current.status === "PUBLISHED" && !current.publishedSnapshot)
    throw new ApiError(409, "Published revision is unavailable");
  const previousStatus = current.status;
  const transitionId = crypto.randomUUID();
  const updated = await Publication.findOneAndUpdate(
    {
      _id: id,
      creator: creatorId,
      status: previousStatus,
      statusVersion: version,
    },
    {
      $set: {
        status: "CHANGES_REQUESTED",
        creatorVisibleFeedback: "",
        lastTransitionId: transitionId,
      },
      $inc: { statusVersion: 1 },
    },
    { new: true },
  ).select("+submittedSnapshot +shareToken").populate("series", "name");
  if (!updated)
    throw new ApiError(409, "Publication changed or is already being edited");
  await history(updated, previousStatus === "PENDING_REVIEW" ? "REVIEW_SUBMISSION_REOPENED" : "REVISION_STARTED", previousStatus, transitionId);
  return updated;
}
export async function cancelPublishedRevision(creatorId, id, payload) {
  ensureId(id);
  const version = expectedVersion(payload);
  return withTransactionFallback(async (session) => {
    const current = await Publication.findOne({
      _id: id,
      creator: creatorId,
      status: "CHANGES_REQUESTED",
      statusVersion: version,
      publishedSnapshot: { $exists: true },
    }).session(session);
    if (!current?.publishedSnapshot)
      throw new ApiError(409, "This planet revision cannot be canceled");

    const snapshot = plain(current.publishedSnapshot);
    const metadata = snapshot.metadata || {};
    const transitionId = crypto.randomUUID();
    const restoredMetadata = {
      title: metadata.title || "",
      summary: metadata.summary || "",
      description: metadata.description || "",
      category: metadata.category || "",
      series: metadata.series || null,
      visibility: metadata.visibility || "PUBLIC",
      entityRefs: metadata.entityRefs || [],
      tags: metadata.tags || [],
      planet: metadata.planet,
      pricing: metadata.pricing,
      previewPolicy: metadata.previewPolicy,
      replyToSeen: metadata.replyToSeen || null,
      status: "PUBLISHED",
      creatorVisibleFeedback: "",
      submittedSnapshot: current.publishedSnapshot,
      submittedVersion: current.publishedVersion,
      lastTransitionId: transitionId,
    };
    const unsetMetadata = {};
    for (const field of ["coverMedia", "introMedia", "replyToSeen"]) {
      if (metadata[field]) restoredMetadata[field] = metadata[field];
      else unsetMetadata[field] = 1;
    }
    const restored = await Publication.findOneAndUpdate(
      {
        _id: id,
        creator: creatorId,
        status: "CHANGES_REQUESTED",
        statusVersion: version,
      },
      {
        $set: restoredMetadata,
        $unset: unsetMetadata,
        $inc: { statusVersion: 1, draftVersion: 1 },
      },
      { new: true, runValidators: true, session },
    ).select("+submittedSnapshot +shareToken").populate("series", "name");
    if (!restored)
      throw new ApiError(409, "Planet changed while canceling the revision");

    await Chapter.deleteMany({ publication: id }).session(session);
    if (snapshot.chapters?.length) {
      await Chapter.insertMany(
        snapshot.chapters.map((chapter, order) => ({
          publication: id,
          stableChapterId: chapter.stableChapterId,
          order,
          title: chapter.title,
          blocks: chapter.blocks || [],
          isPreview: Boolean(chapter.isPreview),
          releaseMode: chapter.releaseMode || "IMMEDIATE",
          releaseAt: chapter.releaseAt || null,
          draftVersion: Math.max(1, Number(chapter.draftVersion) || 1),
        })),
        { session },
      );
    }
    await history(restored, "REVISION_CANCELED", "CHANGES_REQUESTED", transitionId, session);
    return restored;
  });
}
export async function archivePublication(creatorId, id, payload) { ensureId(id); const version = expectedVersion(payload); const current = await Publication.findOne({ _id: id, creator: creatorId }); if (!current) throw new ApiError(404, "Publication not found"); if (!["DRAFT", "CHANGES_REQUESTED", "REJECTED", "PUBLISHED"].includes(current.status)) throw new ApiError(409, "Publication cannot be archived"); const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, status: current.status, statusVersion: version }, { $set: { status: "ARCHIVED", archivedAt: new Date() }, $inc: { statusVersion: 1 } }, { new: true }); if (!updated) throw new ApiError(409, "Publication changed before archive"); await history(updated, "ARCHIVED", current.status); return updated; }
export async function restorePublication(creatorId, id, payload) {
  ensureId(id);
  const version = expectedVersion(payload);
  const current = await Publication.findOne({ _id: id, creator: creatorId, status: "ARCHIVED" }).select("+submittedSnapshot +shareToken");
  if (!current) throw new ApiError(409, "Publication is not archived");
  const previous = await PublicationReviewHistory.findOne({ publication: id, action: "ARCHIVED" }).sort({ createdAt: -1 }).lean();
  const status = current.publishedSnapshot ? "PUBLISHED" : ["DRAFT", "CHANGES_REQUESTED", "REJECTED"].includes(previous?.previousStatus) ? previous.previousStatus : "DRAFT";
  const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, status: "ARCHIVED", statusVersion: version }, { $set: { status }, $unset: { archivedAt: 1 }, $inc: { statusVersion: 1 } }, { new: true }).select("+submittedSnapshot +shareToken").populate("series", "name");
  if (!updated) throw new ApiError(409, "Publication changed before restoration");
  await history(updated, "RESTORED", "ARCHIVED");
  return updated;
}
export async function toggleSeenPinned(creatorId, id, payload) { ensureId(id); const version = expectedVersion(payload); const pinned = Boolean(payload.pinned); const current = await Publication.findOne({ _id: id, creator: creatorId, kind: "SEEN", status: { $in: ["PUBLISHED", "CHANGES_REQUESTED"] } }).select("+submittedSnapshot +shareToken").populate("series", "name"); if (!current) throw new ApiError(404, "Seen not found"); const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, kind: "SEEN", status: current.status, statusVersion: version }, { $set: { isPinned: pinned }, $inc: { statusVersion: 1 } }, { new: true, runValidators: true }).select("+submittedSnapshot +shareToken").populate("series", "name"); if (!updated) throw new ApiError(409, "Seen changed before pinning"); return updated; }
export async function deleteSeenPublication(creatorId, id, payload) { ensureId(id); const version = expectedVersion(payload); const current = await Publication.findOne({ _id: id, creator: creatorId, kind: "SEEN", status: { $ne: "REMOVED" } }); if (!current) throw new ApiError(404, "Seen not found"); const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, kind: "SEEN", status: current.status, statusVersion: version }, { $set: { status: "REMOVED", series: null, archivedAt: new Date(), isPinned: false }, $inc: { statusVersion: 1 } }, { new: true }); if (!updated) throw new ApiError(409, "Seen changed before deletion"); await history(updated, "REMOVED", current.status); return updated; }
export async function deletePlanet(creatorId, id, payload) { ensureId(id); const version = expectedVersion(payload); const current = await Publication.findOne({ _id: id, creator: creatorId, kind: { $in: ["WORLD", "PREMIUM_WORLD", "EXPERIENCE"] } }); if (!current) throw new ApiError(404, "Publication not found"); if (current.status === "ARCHIVED") return current; const updated = await Publication.findOneAndUpdate({ _id: id, creator: creatorId, kind: { $in: ["WORLD", "PREMIUM_WORLD", "EXPERIENCE"] }, status: current.status, statusVersion: version }, { $set: { status: "ARCHIVED", archivedAt: new Date() }, $inc: { statusVersion: 1 } }, { new: true }); if (!updated) throw new ApiError(409, "Publication changed before deletion"); await history(updated, "ARCHIVED", current.status); return updated; }
export async function ownerPublication(creatorId, id) { ensureId(id); const publication = await Publication.findOne({ _id: id, creator: creatorId }).select("+submittedSnapshot +shareToken").populate("series", "name"); if (!publication) throw new ApiError(404, "Publication not found"); const chapters = await Chapter.find({ publication: id }).sort({ order: 1 }).lean(); return { publication, chapters }; }
