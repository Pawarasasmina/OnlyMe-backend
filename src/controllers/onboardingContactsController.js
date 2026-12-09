import { asyncHandler } from '../utils/asyncHandler.js';
import { sendResponse } from '../utils/response.js';
import { matchOnboardingContacts } from '../services/onboardingContactsService.js';
export const matchContacts = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  return sendResponse(res, 200, 'Contacts matched', await matchOnboardingContacts(req.user, req.body?.phoneNumbers));
});
