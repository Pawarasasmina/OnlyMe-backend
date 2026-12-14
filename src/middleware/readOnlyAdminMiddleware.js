// B16: least privilege for read-only administrator accounts.
// - Emails and phone numbers in every /admin JSON response are masked for read-only admins.
// - Staff and role-policy areas are refused for them (Main Admin with full access only).
import ApiError from "../utils/ApiError.js";

const EMAIL_KEYS = new Set(["email", "contactEmail", "businessEmail", "payoutEmail"]);
const PHONE_KEYS = new Set(["phone", "phoneNumber", "contactPhone", "businessPhone"]);

export function maskEmail(value) {
  if (typeof value !== "string" || !value.includes("@")) return value;
  const [local, domain] = value.split("@");
  return `${local.slice(0, 2)}${"*".repeat(Math.max(3, local.length - 2))}@${domain}`;
}

export function maskPhone(value) {
  if (typeof value !== "string" || value.replace(/\D/g, "").length < 4) return value;
  return `•••• ${value.replace(/\D/g, "").slice(-4)}`;
}

export function maskPersonalData(value, depth = 0) {
  if (depth > 12 || value === null || typeof value !== "object") return value;
  if (value instanceof Date || (typeof value.toHexString === "function")) return value;
  if (Array.isArray(value)) return value.map((item) => maskPersonalData(item, depth + 1));
  const plain = typeof value.toJSON === "function" ? value.toJSON() : value;
  if (plain !== value) return maskPersonalData(plain, depth + 1);
  const masked = {};
  for (const [key, item] of Object.entries(value)) {
    if (EMAIL_KEYS.has(key)) masked[key] = maskEmail(item);
    else if (PHONE_KEYS.has(key)) masked[key] = maskPhone(item);
    else masked[key] = maskPersonalData(item, depth + 1);
  }
  return masked;
}

export function maskPersonalDataForReadOnlyAdmin(req, res, next) {
  if (req.user?.role !== "admin" || !req.user.adminReadOnly) return next();
  const json = res.json.bind(res);
  res.json = (body) => json(maskPersonalData(body));
  return next();
}

export function denyReadOnlyAdmin(req, _res, next) {
  if (req.user?.role === "admin" && req.user.adminReadOnly) {
    return next(new ApiError(403, "Read-only administrators cannot open staff and role settings", "ADMIN_READ_ONLY"));
  }
  return next();
}
