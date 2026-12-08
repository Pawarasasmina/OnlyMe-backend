export const REFERRAL_SOURCES = Object.freeze(['instagram', 'tiktok', 'seen', 'other']);
const labels = ['Instagram bio', 'TikTok bio', 'Shared Seens', 'Other'];

export function parseReferralCode(value) {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const match = /^([cf])-([a-z0-9_.]+)-([a-f0-9]{9})(?:\.src-(instagram|tiktok|seen|other))?$/.exec(normalized);
  return match ? { code: normalized, baseCode: `${match[1]}-${match[2]}-${match[3]}`, username: match[2], type: match[1] === 'c' ? 'creator' : 'friend', source: match[4] || 'other' } : null;
}

// Both registration and explicit invitation acceptance can record the same
// person. Their earliest join is authoritative, including untagged legacy joins.
export function summarizeReferralSources(events) {
  const people = new Map();
  for (const event of [...events].sort((a, b) => (new Date(a.at).getTime() || 0) - (new Date(b.at).getTime() || 0))) {
    if (!event.personId || people.has(String(event.personId))) continue;
    people.set(String(event.personId), event);
  }
  const total = people.size;
  const counts = REFERRAL_SOURCES.map(source => [...people.values()].filter(row => (REFERRAL_SOURCES.includes(row.source) ? row.source : 'other') === source).length);
  const exact = counts.map(count => total ? count / total * 100 : 0);
  const percentages = exact.map(Math.floor);
  let remaining = total ? 100 - percentages.reduce((sum, value) => sum + value, 0) : 0;
  const order = exact.map((value, index) => ({ index, remainder: value - percentages[index] })).sort((a, b) => b.remainder - a.remainder);
  for (const row of order) { if (remaining-- <= 0) break; percentages[row.index]++; }
  return {
    total,
    creators: [...people.values()].filter(row => row.type === 'creator').length,
    friends: [...people.values()].filter(row => row.type !== 'creator').length,
    sources: REFERRAL_SOURCES.map((source, index) => ({ source, label: labels[index], count: counts[index], percent: percentages[index] })),
  };
}
