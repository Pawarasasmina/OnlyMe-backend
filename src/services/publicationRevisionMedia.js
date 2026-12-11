export function publishedSnapshotUsesMedia(snapshot, assetId) {
  if (!snapshot || !assetId) return false;
  const media = [snapshot.metadata?.coverMedia, snapshot.metadata?.introMedia,
    ...(snapshot.chapters || []).flatMap(chapter => (chapter.blocks || []).map(block => block.media))];
  return media.some(item => item?.assetId === assetId);
}
