import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  codeHash: { type: String, required: true, unique: true },
  challenge: { type: String, required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  authVersion: { type: Number, required: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
});
export default mongoose.model('MobileOAuthCode', schema);
