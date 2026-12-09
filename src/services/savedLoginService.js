import crypto from 'node:crypto';
import SavedLogin from '../models/SavedLogin.js';
import ApiError from '../utils/ApiError.js';
export const savedLoginHash = token => crypto.createHash('sha256').update(token).digest('hex');
export function assertSavedLoginUser(user, credential) {
  if (!user || user.role === 'admin' || user.status !== 'active' || user.twoFactorEnabled || (user.authVersion || 0) !== credential.authVersion || user.loginRestrictedUntil > new Date() || user.unsafeRestrictedUntil > new Date() || credential.expiresAt <= new Date()) throw new ApiError(401, 'Please sign in with your password again.');
}
export async function createSavedLogin(user) {
  if (user.role === 'admin' || user.twoFactorEnabled) throw new ApiError(403, 'Use your password and authenticator to sign in to this account.');
  const token = crypto.randomBytes(32).toString('hex');
  await SavedLogin.create({ tokenHash: savedLoginHash(token), user: user._id, authVersion: user.authVersion || 0, expiresAt: new Date(Date.now() + 90 * 86400000) });
  return { token };
}
export function savedLoginToken(body) {
  const token = body?.token;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new ApiError(401, 'Please sign in with your password again.');
  return token;
}
