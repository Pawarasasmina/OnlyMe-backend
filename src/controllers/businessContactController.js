import User from '../models/User.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sendResponse } from '../utils/response.js';
import ApiError from '../utils/ApiError.js';
import { profileAccountType } from '../constants/profileCategoryConstants.js';
import { validateBusinessContact } from '../validators/businessContactValidator.js';
export const updateBusinessContact = asyncHandler(async (req, res) => {
  if (profileAccountType(req.user) !== 'business' || req.user.role === 'admin') throw new ApiError(403, 'Business profiles only');
  const { kind, value } = validateBusinessContact(req.body);
  const user = await User.findByIdAndUpdate(req.user._id, { $set: { [`businessContact.${kind}`]: value } }, { new: true, runValidators: true });
  return sendResponse(res, 200, 'Contact details saved', { businessContact: user.businessContact });
});
