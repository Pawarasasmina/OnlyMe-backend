import mongoose from 'mongoose';
import Publication from '../models/Publication.js';
import PremiumMembership from '../models/PremiumMembership.js';
import UserBlock from '../models/UserBlock.js';
import Conversation from '../models/Conversation.js';
import Message from '../models/Message.js';
import OrbitSignal from '../models/OrbitSignal.js';
import ApiError from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sendResponse } from '../utils/response.js';
import { emitPrivateMessage } from '../services/responsePrivacyService.js';

export async function requireWorldStory(req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new ApiError(404, 'World story not found');
  const publication = await Publication.findOne({ _id: req.params.id, kind: 'PREMIUM_WORLD', status: { $in: ['PUBLISHED', 'CHANGES_REQUESTED'] }, publishedSnapshot: { $exists: true } }).select('creator publishedSnapshot').populate('creator', 'name username avatar status').lean();
  if (!publication || publication.creator?.status !== 'active') throw new ApiError(404, 'World story not found');
  const creatorId = publication.creator._id;
  if (String(creatorId) === String(req.user._id)) throw new ApiError(400, 'You cannot reply to your own World story');
  const active = await PremiumMembership.exists({ user: req.user._id, premiumPublication: publication._id, status: { $in: ['ACTIVE', 'CANCEL_AT_PERIOD_END'] }, currentPeriodEnd: { $gt: new Date() } });
  if (!active) throw new ApiError(403, 'An active World membership is required', 'WORLD_MEMBERSHIP_REQUIRED');
  if (await UserBlock.exists({ $or: [{ blocker: req.user._id, blocked: creatorId }, { blocker: creatorId, blocked: req.user._id }] })) throw new ApiError(404, 'World story not found');
  for (const chapter of publication.publishedSnapshot.chapters || []) {
    if (chapter.releaseMode === 'SCHEDULED' && (!chapter.releaseAt || new Date(chapter.releaseAt) > new Date())) continue;
    const block = (chapter.blocks || []).find(item => String(item.id) === req.params.blockId && item.metadata?.storyPreview && ['IMAGE', 'VIDEO'].includes(item.type) && (item.media?.secureUrl || item.media?.url));
    if (block) return { publication, block, creatorId };
  }
  throw new ApiError(404, 'World story not found');
}

export const replyWorldStory = asyncHandler(async (req, res) => {
  const { publication, block, creatorId } = await requireWorldStory(req);
  if (block.metadata?.allowReplies === false) throw new ApiError(403, 'Replies are disabled for this story');
  const body = String(req.body.body || '').trim(), clientMessageId = String(req.body.clientMessageId || '');
  if (!body || body.length > 1000) throw new ApiError(400, 'Reply must contain 1 to 1,000 characters');
  if (!/^[a-zA-Z0-9:_-]{1,100}$/.test(clientMessageId)) throw new ApiError(400, 'A valid reply identifier is required');
  const previous = await Message.findOne({ sender: req.user._id, clientMessageId });
  const verifyReplay = message => {
    if (String(message.recipient) !== String(creatorId) || String(message.storyReply?.worldPublication) !== String(publication._id) || message.storyReply?.worldBlockId !== req.params.blockId || message.body !== body) throw new ApiError(409, 'This reply identifier has already been used');
    return sendResponse(res, 200, 'World story reply sent', { messageId: String(message._id), idempotentReplay: true });
  };
  if (previous) return verifyReplay(previous);
  const conversation = await Conversation.findOneAndUpdate({ fan: req.user._id, creator: creatorId }, { $set: { status: 'ACTIVE', declinedAt: null }, $setOnInsert: { acceptedAt: new Date(), acceptedByCreator: false } }, { new: true, upsert: true });
  const caption = String(block.metadata.caption || block.metadata.label || '').slice(0, 300);
  const imageUrl = block.type === 'VIDEO' ? block.media.thumbnailUrl || block.media.posterUrl || '' : block.media.secureUrl || block.media.url;
  let message;
  try { message = await Message.create({ sender: req.user._id, recipient: creatorId, clientMessageId, body, mediaType: 'text', ppm: false, storyReply: { worldPublication: publication._id, worldBlockId: req.params.blockId, imageUrl, caption } }); }
  catch (error) { if (error.code !== 11000) throw error; const duplicate = await Message.findOne({ sender: req.user._id, clientMessageId }); if (!duplicate) throw error; return verifyReplay(duplicate); }
  await emitPrivateMessage(req.app?.get?.('io'), creatorId, 'messages:new', { message: { id: String(message._id), clientMessageId, senderId: String(req.user._id), recipientId: String(creatorId), body, mediaType: 'text', createdAt: message.createdAt, readAt: null, storyReply: { worldId: String(publication._id), worldBlockId: req.params.blockId, imageUrl, caption } }, participant: { id: String(req.user._id), name: req.user.name, username: req.user.username, avatarUrl: req.user.avatar || '' }, conversationStatus: conversation.status });
  return sendResponse(res, 201, 'World story reply sent', { messageId: String(message._id) });
});

export const seeWorldStory = asyncHandler(async (req, res) => {
  const { creatorId } = await requireWorldStory(req);
  const signal = await OrbitSignal.findOneAndUpdate({ sender: req.user._id, targetUser: creatorId, type: 'SEE_YOU', status: 'active' }, { $set: { acknowledgedAt: null, signaledAt: new Date() }, $setOnInsert: { sender: req.user._id, targetUser: creatorId, type: 'SEE_YOU', status: 'active' } }, { new: true, upsert: true, setDefaultsOnInsert: true });
  return sendResponse(res, 201, 'I see you sent', { signalId: String(signal._id) });
});
