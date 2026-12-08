import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReferralCode, summarizeReferralSources } from './referralSources.js';

test('tagged invitation codes preserve canonical identity and reject unsupported tags', () => {
  const base = 'c-max.name-123456abc';
  for (const source of ['instagram', 'tiktok', 'seen', 'other']) {
    assert.deepEqual(parseReferralCode(`${base}.src-${source}`), { code: `${base}.src-${source}`, baseCode: base, username: 'max.name', type: 'creator', source });
  }
  assert.equal(parseReferralCode(base).source, 'other');
  assert.equal(parseReferralCode(`  ${base.toUpperCase()}  `).baseCode, base);
  for (const code of [`${base}.src-unknown`, `${base}.src-instagram.src-tiktok`, `${base}?source=instagram`, {}, 'invalid']) assert.equal(parseReferralCode(code), null);
});

test('source totals deduplicate people, keep first attribution and round to 100 percent', () => {
  const summary = summarizeReferralSources([
    { personId: 'one', source: 'tiktok', type: 'creator', at: new Date('2026-12-04T01:00:00.200Z') },
    { personId: 'one', source: 'instagram', type: 'creator', at: new Date('2026-12-04T01:00:00.100Z') },
    { personId: 'two', source: 'seen', type: 'friend' },
    { personId: 'three', type: 'friend' },
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.creators, 1);
  assert.equal(summary.friends, 2);
  assert.deepEqual(summary.sources.map(row => row.count), [1, 0, 1, 1]);
  assert.equal(summary.sources.reduce((sum, row) => sum + row.percent, 0), 100);
  assert.equal(JSON.stringify(summary).includes('personId'), false);
  assert.ok(summarizeReferralSources([]).sources.every(row => row.count === 0 && row.percent === 0));
});
