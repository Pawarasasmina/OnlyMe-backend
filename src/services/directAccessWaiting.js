// Count incoming, unexpired windows that still need their creator's first reply.
// Keep this independent of the paginated inbox, including Premium allowances.
export function directAccessWaitingFilter(creator, now = new Date()) {
  return {
    creator,
    status: 'OPEN',
    settlementStatus: { $in: ['HELD', 'INCLUDED'] },
    expiresAt: { $gt: now },
    firstCreatorReplyAt: null,
    answeredAt: null,
    refundedAt: null,
  };
}
