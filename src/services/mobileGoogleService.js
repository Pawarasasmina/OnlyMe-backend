import crypto from 'node:crypto';
import MobileOAuthCode from '../models/MobileOAuthCode.js';
import ApiError from '../utils/ApiError.js';
export const oauthHash = value => crypto.createHash('sha256').update(value).digest('hex');
export async function createMobileOAuthCode(user, challenge) {
  if (!/^[a-f0-9]{64}$/.test(challenge || '')) throw new ApiError(400, 'Invalid mobile login challenge');
  const code = crypto.randomBytes(32).toString('hex');
  await MobileOAuthCode.create({ codeHash: oauthHash(code), challenge, user: user._id, authVersion: user.authVersion || 0, expiresAt: new Date(Date.now() + 60000) });
  return code;
}
export async function consumeMobileOAuthCode(code, verifier) {
  if (!/^[a-f0-9]{64}$/.test(code || '') || !/^[a-f0-9]{64}$/.test(verifier || '')) throw new ApiError(401, 'Google login expired. Please try again.');
  const saved = await MobileOAuthCode.findOneAndDelete({ codeHash: oauthHash(code), challenge: oauthHash(verifier), expiresAt: { $gt: new Date() } });
  if (!saved) throw new ApiError(401, 'Google login expired. Please try again.');
  return saved;
}
