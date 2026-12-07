import GroupConversation from "../models/GroupConversation.js";

export async function listOwnerWorldCircles(publicationId) {
  const circles = await GroupConversation.find({ premiumWorld: publicationId, isWorldCircle: true, deletedAt: null })
    .select("name description members")
    .populate("members", "name username avatar")
    .sort({ createdAt: 1 })
    .lean();
  return circles.map(circle => ({
    id: String(circle._id), name: circle.name, description: circle.description || "",
    memberCount: circle.members.length,
    memberPreview: circle.members.filter(Boolean).slice(0, 3).map(member => ({
      id: String(member._id), name: member.name, username: member.username, avatar: member.avatar || "",
    })),
  }));
}
