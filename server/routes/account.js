// Account and security: password, email, signing out everywhere, your data, and the admin's backup
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const models = require('../models');
const { auth, adminOnly } = require('../middleware/auth');
const access = require('../services/access');
const { User, Post, PostComment, PostLike, PostReport, Profile, Subscription, Payment, MomoPayment, AIToken } = models;

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const safe = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[account]', e.message);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong. Please try again.' });
});
const token = id => jwt.sign({ id }, process.env.JWT_SECRET || 'peacemindset_secret', { expiresIn: '90d' });
const check = async (req) => { if (!req.body.password || !await bcrypt.compare(String(req.body.password), req.user.password)) throw bad('Your current password is not correct', 403); };
const pay = () => require('../models/tutorpay');

router.get('/summary', auth, safe(async (req, res) => {
  const u = req.user, { TutorAccess } = pay();
  const out = {
    name: u.name, email: u.email, role: u.role, phone: u.phone || '', grade: u.grade || '', province: u.province || '', bio: u.bio || '', photo: u.avatarUrl || '', joined: u.createdAt,
    posts: await Post.countDocuments({ author_id: u._id, status: 'approved' })
  };
  if (u.role === 'student') out.subjects = (await TutorAccess.find({ student_id: u._id, expires_at: { $gt: new Date() } })).map(a => ({ subject_id: a.subject_id, expires_at: a.expires_at }));
  if (u.role === 'tutor') out.paid_until = await access.tutorFeeExpiry(u._id);
  res.json(out);
}));

router.put('/password', auth, safe(async (req, res) => {
  await check(req);
  const next = String(req.body.next || '');
  if (next.length < 6) throw bad('The new password must be at least 6 characters');
  await User.updateOne({ _id: req.user._id }, { password: await bcrypt.hash(next, 10), token_after: new Date() });
  res.json({ token: token(req.user._id) });
}));
router.put('/email', auth, safe(async (req, res) => {
  await check(req);
  const email = String(req.body.email || '').toLowerCase().trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a real email address');
  if (await User.findOne({ email, _id: { $ne: req.user._id } })) throw bad('That email is already used', 409);
  await User.updateOne({ _id: req.user._id }, { email });
  res.json({ email });
}));
router.post('/logout-all', auth, safe(async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { token_after: new Date() });
  req.app.get('io')?.in('user_' + req.user._id).disconnectSockets?.(true);
  res.json({ token: token(req.user._id) });
}));

const PRIVATE_FIELDS = ['password', 'resetToken', 'resetTokenExpiry', 'token_after'];
const clean = doc => { const o = doc.toObject ? doc.toObject() : { ...doc }; PRIVATE_FIELDS.forEach(k => delete o[k]); return o; };
router.get('/export', auth, safe(async (req, res) => {
  const id = req.user._id, { TutorPayment, TutorFee, TutorAccess } = pay();
  const mine = async (M, key) => (await M.find({ [key]: id })).map(clean);
  res.json({
    exported_at: new Date(), account: clean(req.user), profile: await mine(Profile, 'user_id'), posts: await mine(Post, 'author_id'), comments: await mine(PostComment, 'author_id'),
    payments: await mine(TutorPayment, req.user.role === 'tutor' ? 'tutor_id' : 'student_id'), membership_fees: await mine(TutorFee, 'tutor_id'),
    subjects: await mine(TutorAccess, 'student_id'), older_payments: await mine(Payment, 'student_id'), subscriptions: await mine(Subscription, 'student_id'), mobile_money: await mine(MomoPayment, 'user_id')
  });
}));

// Removes the person and what they posted. Payment records stay, as the school's accounts.
router.delete('/', auth, safe(async (req, res) => {
  if (req.user.role === 'admin') throw bad('The admin account cannot be deleted here', 403);
  await check(req);
  const id = req.user._id, posts = (await Post.find({ author_id: id })).map(p => p._id);
  await Post.deleteMany({ author_id: id });
  await Promise.all([PostComment, PostLike, PostReport].map(M => M.deleteMany({ post_id: { $in: posts } })));
  await Promise.all([PostComment.deleteMany({ author_id: id }), PostLike.deleteMany({ user_id: id }), Profile.deleteMany({ user_id: id }), AIToken.deleteMany({ student_id: id }),
    pay().PayInfo.deleteMany({ tutor_id: id })]);
  await User.deleteOne({ _id: id });
  res.json({ ok: true });
}));

// Everything in the database as one file, for the admin to keep somewhere safe
router.get('/backup', auth, adminOnly, safe(async (req, res) => {
  const all = { ...models, ...pay() };
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', 'attachment; filename="school-backup-' + new Date().toISOString().slice(0, 10) + '.json"');
  res.write('{"made_at":' + JSON.stringify(new Date()));
  if (mongoose.models.MaterialText) all.MaterialText = mongoose.models.MaterialText;
  for (const [name, M] of Object.entries(all)) {
    if (!M || typeof M.find !== 'function') continue;
    res.write(',' + JSON.stringify(name) + ':' + JSON.stringify((await M.find({})).map(clean)));
  }
  res.end('}');
}));
module.exports = router;
