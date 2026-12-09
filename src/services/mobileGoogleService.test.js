import test from 'node:test';
import assert from 'node:assert/strict';
import MobileOAuthCode from '../models/MobileOAuthCode.js';
import { createMobileOAuthCode, consumeMobileOAuthCode, oauthHash } from './mobileGoogleService.js';
test('mobile Google code is short lived, hashed, bound to verifier, and consumable once', async t => {
  let record;
  t.mock.method(MobileOAuthCode, 'create', async value => { record = value; });
  t.mock.method(MobileOAuthCode, 'findOneAndDelete', async filter => { if (record && filter.codeHash === record.codeHash && filter.challenge === record.challenge && record.expiresAt > filter.expiresAt.$gt) { const found = record; record = null; return found; } return null; });
  const verifier = 'a'.repeat(64);
  const code = await createMobileOAuthCode({ _id: 'member', authVersion: 2 }, oauthHash(verifier));
  assert.notEqual(record.codeHash, code);
  assert.ok(record.expiresAt.getTime() <= Date.now() + 60000);
  await assert.rejects(consumeMobileOAuthCode(code, 'b'.repeat(64)), /expired/);
  assert.equal((await consumeMobileOAuthCode(code, verifier)).authVersion, 2);
  await assert.rejects(consumeMobileOAuthCode(code, verifier), /expired/);
  await assert.rejects(createMobileOAuthCode({ _id: 'member' }, 'invalid'), /challenge/);
});
