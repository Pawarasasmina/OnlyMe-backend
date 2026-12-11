import test from 'node:test';
import assert from 'node:assert/strict';
import { publishedSnapshotUsesMedia } from './publicationRevisionMedia.js';
test('removing draft media retains assets referenced by the live published revision', () => {
  const snapshot = { metadata: { coverMedia: { assetId: 'live-cover' }, introMedia: { assetId: 'live-voice' } }, chapters: [{ blocks: [{ media: { assetId: 'live-photo' } }] }] };
  for (const id of ['live-cover', 'live-voice', 'live-photo']) assert.equal(publishedSnapshotUsesMedia(snapshot, id), true);
  assert.equal(publishedSnapshotUsesMedia(snapshot, 'draft-only'), false);
  assert.equal(publishedSnapshotUsesMedia(undefined, 'draft-only'), false);
});
