export function canViewProfileSaved({ ownerId, viewerId, visibility = "everyone", following = false, blocked = false }) {
  if (viewerId && String(ownerId) === String(viewerId)) return true;
  if (blocked) return false;
  if (visibility === "everyone") return true;
  if (visibility === "followers") return Boolean(viewerId && following);
  return false;
}
