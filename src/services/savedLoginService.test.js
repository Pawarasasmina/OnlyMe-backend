import test from 'node:test';
import assert from 'node:assert/strict';
import SavedLogin from '../models/SavedLogin.js';
import { assertSavedLoginUser, createSavedLogin, savedLoginHash, savedLoginToken } from './savedLoginService.js';
test('saved login stores a hash rather than password or raw credential', async t => {
  let record;
  t.mock.method(SavedLogin, 'create', async value => { record = value; });
  const { token } = await createSavedLogin({ _id: 'member', role: 'fan', authVersion: 3 });
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(record.tokenHash, savedLoginHash(token));
  assert.notEqual(record.tokenHash, token);
  assert.equal(record.authVersion, 3);
  assert.ok(record.expiresAt > new Date());
  assert.equal(savedLoginToken({ token }), token);
  assert.throws(() => savedLoginToken({ token: 'invalid' }), /password/);
});
test('saved login respects password changes, expiry, restrictions and two factor authentication', async () => {
  const user = { role: 'fan', status: 'active', authVersion: 3 };
  const credential = { authVersion: 3, expiresAt: new Date(Date.now() + 60000) };
  assert.doesNotThrow(() => assertSavedLoginUser(user, credential));
  for (const changes of [{ authVersion: 4 }, { status: 'deleted' }, { status: 'deactivated' }, { role: 'admin' }, { twoFactorEnabled: true }, { loginRestrictedUntil: new Date(Date.now() + 60000) }, { unsafeRestrictedUntil: new Date(Date.now() + 60000) }]) assert.throws(() => assertSavedLoginUser({ ...user, ...changes }, credential), /password/);
  assert.throws(() => assertSavedLoginUser(user, { ...credential, expiresAt: new Date(0) }), /password/);
  await assert.rejects(createSavedLogin({ ...user, twoFactorEnabled: true }), /authenticator/);
});
