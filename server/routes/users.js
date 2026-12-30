const express = require('express');
const router = express.Router();
const { User } = require('../models');
const { auth, adminOnly } = require('../middleware/auth');

const PUBLIC = ['_id', 'name', 'role', 'approved', 'avatar', 'avatarUrl', 'bio', 'subjects', 'grade', 'is_online', 'last_seen', 'createdAt'];
const ADMIN = [...PUBLIC, 'email', 'phone', 'province', 'trial_ends'];
const visible = (u, admin) => Object.fromEntries((admin ? ADMIN : PUBLIC).filter(k => u[k] !== undefined).map(k => [k, u[k]]));

router.get('/', auth, async (req, res) => {
  try {
    const users = await User.find({ role: { $ne: 'admin' } }).sort('-createdAt').lean();
    res.json(users.map(u => visible(u, req.user.role === 'admin')));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/:id/approve', auth, adminOnly, async (req, res) => {
  try {
    const found = await User.findById(req.params.id);
    if (!found) return res.status(404).json({ error: 'User not found' });
    if (found.role === 'tutor') return res.status(400).json({ error: 'Review this tutor under Tutor Forms, then approve there.' });
    const u = await User.findByIdAndUpdate(req.params.id, { approved: true }, { new: true });
    res.json(visible(u.toObject(), true));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.delete('/:id', auth, adminOnly, async (req, res) => {
  try {
    await User.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
