import fs from "node:fs/promises";
import { v2 as cloudinary } from "cloudinary";
import { env } from "../config/env.js";
import ProfileMedia from "../models/ProfileMedia.js";
import ApiError from "../utils/ApiError.js";
import { ownsStoragePath } from "./storageBrand.js";
import { worldCoverCropTransforms, worldCoverTrimTransforms } from "./worldCoverCrop.js";

cloudinary.config({ cloud_name: env.cloudinaryCloudName, api_key: env.cloudinaryApiKey, api_secret: env.cloudinaryApiSecret, secure: true });
const configured = () => { if (!env.cloudinaryCloudName || !env.cloudinaryApiKey || !env.cloudinaryApiSecret) throw new ApiError(503, "Cloudinary publication storage is not configured"); };
const mediaRule = (type) => type === "IMAGE" ? { resourceType: "image", formats: ["jpg", "jpeg", "png", "webp"] } : ["VIDEO"].includes(type) ? { resourceType: "video", formats: ["mp4", "mov", "webm"] } : ["AUDIO", "VOICE"].includes(type) ? { resourceType: "video", formats: ["mp3", "wav", "aac", "flac", "webm", "ogg", "mp4", "m4a"] } : null;

export async function uploadPublicationFile({ blockId, chapterId, creatorId, file, mediaType, publicationId, soundtrackAssetId = "", coverCrop, coverTrim }) {
  configured(); const rule = mediaRule(mediaType); if (!rule || !file?.path) throw new ApiError(400, "Valid publication media is required");
  const folder = `atseen/publications/${creatorId}/${publicationId}/${chapterId}/${blockId}`;
  const videoTransformation = soundtrackAssetId
    ? [
      { width: 1280, height: 720, crop: "limit", duration: 12 },
      { overlay: `audio:authenticated:${soundtrackAssetId.replaceAll("/", ":")}`, effect: "volume:-80" },
      { flags: "layer_apply" },
    ]
    : [{ width: 1920, height: 1080, crop: "limit" }];
  try { const coverTransformation = worldCoverCropTransforms(coverCrop); const trimTransformation = worldCoverTrimTransforms(coverTrim); if (trimTransformation.length && mediaType !== "VIDEO") throw new ApiError(400, "Only video covers can be trimmed"); const asset = await cloudinary.uploader.upload(file.path, { resource_type: rule.resourceType, type: "authenticated", folder, allowed_formats: rule.formats, timeout: 300_000, ...(coverTransformation.length || trimTransformation.length ? { transformation: [...trimTransformation, ...(coverTransformation.length ? coverTransformation : videoTransformation)] } : mediaType === "VIDEO" ? { transformation: videoTransformation } : {}), context: { purpose: "publication", creator: String(creatorId), publication: String(publicationId), chapter: String(chapterId), block: String(blockId) } }); const format=String(asset.format||"").toLowerCase();return { assetId: asset.public_id, resourceType: asset.resource_type, mediaType, format, bytes: asset.bytes, width: asset.width, height: asset.height, duration: asset.duration, secureUrl: cloudinary.url(asset.public_id,{secure:true,sign_url:true,type:"authenticated",resource_type:asset.resource_type,format:format||undefined}) }; }
  finally { await fs.unlink(file.path).catch(() => {}); }
}

export async function uploadPublicationSoundtrack({ key, sourceUrl }) {
  configured();
  const asset = await cloudinary.uploader.upload(sourceUrl, {
    resource_type: "video",
    type: "authenticated",
    public_id: `atseen/showcase-soundtracks/${key}`,
    overwrite: true,
    timeout: 300_000,
  });
  return asset.public_id;
}

export async function verifyPublicationAsset({ assetId, blockId, chapterId, creatorId, mediaType, publicationId }) {
  configured(); const rule = mediaRule(mediaType); if (!rule || !assetId) throw new ApiError(400, "Invalid publication asset");
  if (!ownsStoragePath(assetId, `publications/${creatorId}/${publicationId}/${chapterId}/${blockId}`)) throw new ApiError(400, "Media does not belong to this publication block");
  let asset; try { asset = await cloudinary.api.resource(assetId, { resource_type: rule.resourceType, type: "authenticated" }); } catch { throw new ApiError(400, "Publication media could not be verified"); }
  const format = String(asset.format || "").toLowerCase(); if (asset.resource_type !== rule.resourceType || !rule.formats.includes(format) || asset.bytes > env.contentMaxFileSize) throw new ApiError(400, "Publication media type, format, or size is invalid");
  return { assetId: asset.public_id, resourceType: asset.resource_type, mediaType, secureUrl: asset.secure_url, format, bytes: asset.bytes, width: asset.width, height: asset.height, duration: asset.duration };
}

export async function deletePublicationFile(media = {}) {
  if (!media.assetId) return;
  if (await ProfileMedia.exists({ assetId: media.assetId })) return;
  configured();
  await cloudinary.uploader.destroy(media.assetId, {
    invalidate: true,
    resource_type: media.resourceType || (media.mediaType === "IMAGE" ? "image" : "video"),
    type: "authenticated",
  });
}

export function publicationDeliveryUrl(media) {
  if (!media?.assetId) return "";
  if (/^https?:\/\//i.test(media.secureUrl || "") && !ownsStoragePath(media.assetId, "publications")) return media.secureUrl;
  return cloudinary.url(media.assetId, { secure: true, sign_url: true, type: "authenticated", resource_type: media.resourceType || (media.mediaType === "IMAGE" ? "image" : "video"), format: media.format || undefined });
}

export function publicationMobileDeliveryUrl(media) {
  if (!media?.assetId || media.mediaType !== "VIDEO") return "";
  return cloudinary.url(media.assetId, { secure: true, sign_url: true, type: "authenticated", resource_type: "video", format: media.format || undefined, transformation: [{ width: 1280, height: 720, crop: "limit", quality: "auto" }] });
}
