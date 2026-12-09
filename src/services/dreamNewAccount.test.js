import test from 'node:test';
import assert from 'node:assert/strict';
import User from '../models/User.js';
import Dream from '../models/Dream.js';
import { publicDream } from './dreamService.js';
import { getDream } from '../controllers/dreamController.js';
test('new Creator and Business accounts without the legacy approval flag return an empty Dream successfully', async t => {
  let selected;
  const users = [
    { _id: 'business', role: 'fan', profileType: 'business', creatorApprovalStatus: null },
    { _id: 'creator', role: 'fan', profileAccountType: 'creator', creatorApprovalStatus: null },
    { _id: 'legacy', role: 'creator', creatorApprovalStatus: 'approved' },
  ];
  t.mock.method(User, 'findOne', query => {
    assert.equal(query.status, 'active');
    const eligible = query.$or.some(condition => condition.creatorApprovalStatus === selected.creatorApprovalStatus && selected.creatorApprovalStatus === 'approved' || condition.profileType?.$in.includes(selected.profileType) || condition.profileAccountType?.$in.includes(selected.profileAccountType));
    return { select: () => ({ lean: async () => eligible ? selected : null }) };
  });
  t.mock.method(Dream, 'findOne', () => ({ sort: () => ({ populate: () => ({ lean: async () => null }) }) }));
  t.mock.method(Dream, 'countDocuments', async () => 0);
  for (selected of users) {
    assert.equal(await publicDream(selected._id), null);
    const res = { status(value) { this.code = value; return this; }, json(body) { this.body = body; } };
    await getDream({ params: { username: selected._id } }, res, error => { throw error; });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body.data, { dream: null, gifts: [] });
  }
  selected = { _id: 'personal', role: 'fan', profileType: 'personal', creatorApprovalStatus: null };
  await assert.rejects(publicDream('personal'), /Creator not found/);
});
