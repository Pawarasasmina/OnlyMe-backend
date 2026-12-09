import ApiError from '../utils/ApiError.js';
import { normalizePhone } from './authValidator.js';
export function validateBusinessContact(payload = {}) {
  const { kind } = payload;
  if (!['call', 'directions', 'website'].includes(kind) || typeof payload.value !== 'string') throw new ApiError(400, 'Choose a valid contact button');
  let value = payload.value.trim();
  if (!value || value.length > (kind === 'call' ? 40 : 500)) throw new ApiError(400, 'Enter valid contact details');
  if (kind === 'call') { if (!/^\+?[\d\s().-]+$/.test(value)) throw new ApiError(400, 'Enter a valid phone number'); value = normalizePhone(value); }
  if (kind === 'website') {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = `https://${value}`;
    try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.') || url.username || url.password) throw new Error(); value = url.href; } catch { throw new ApiError(400, 'Enter a valid http or https website'); }
  }
  return { kind, value };
}
