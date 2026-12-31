// New students and tutors get a free trial. After it ends the account locks until they pay.
const jwt = require('jsonwebtoken');
const HOURS = Number(process.env.TRIAL_HOURS) || 12;
const SINCE = new Date(process.env.TRIAL_SINCE || '2026-12-29T00:00:00+02:00'); // older accounts keep the old rules

function realDeps() {
  const { User, Subscription } = require('../models');
  return { User, Subscription, access: require('./access') };
}

async function hasPaid(u, d) {
  if (u.role === 'tutor') return !!(await d.access.tutorFeeExpiry(u._id));
  const now = new Date();
  return (await d.access.activeKeys(u._id)).length > 0 ||
    !!(await d.Subscription.exists({ student_id: u._id, status: 'active', payment_status: { $ne: 'pending' }, expires_at: { $gt: now } }));
}

// free = not affected, paid, trial (with ends_at), locked
async function status(u, deps) {
  const d = deps || realDeps();
  const base = { server_time: new Date(), hours: HOURS };
  if (!['student', 'tutor'].includes(u.role) || new Date(u.createdAt) < SINCE) return { ...base, state: 'free' };
  if (u.role === 'tutor' && !u.approved) return { ...base, state: 'free' }; // the clock starts after approval
  if (await hasPaid(u, d)) return { ...base, state: 'paid' };
  let ends = u.trial_ends;
  if (!ends) {
    await d.User.updateOne({ _id: u._id, trial_ends: null }, { trial_ends: new Date(Date.now() + HOURS * 3600000) });
    ends = (await d.User.findById(u._id)).trial_ends;
  }
  return { ...base, state: new Date(ends) > new Date() ? 'trial' : 'locked', ends_at: ends };
}

// What a locked account may still reach: signing in, paying and the school's notices
const OPEN = /^\/(api|exam\/api\/public)?(\/)?(auth|firebase-auth|health|access|tutor-pay|subscriptions|momo|account|announcements|users\/(me|profile))(\/|$|\?)|^\/exam\/api\/public\//;

function gate(deps) {
  return async (req, res, next) => {
    try {
      const token = req.query.token || (req.headers.authorization || '').split(' ')[1];
      if (!token) return next();
      const d = deps || realDeps();
      let id;
      try { id = jwt.verify(token, process.env.JWT_SECRET || 'peacemindset_secret').id; } catch { return next(); }
      const u = await d.User.findById(id);
      if (!u) return next();
      require('./knowledge').as(u);
      if (OPEN.test(req.originalUrl.split('?')[0])) return next();
      if ((await status(u, d)).state === 'locked')
        return res.status(402).json({ error: 'Your ' + HOURS + '-hour free trial has ended. Pay to continue.', code: 'TRIAL_OVER' });
      next();
    } catch (e) { console.error('[trial]', e.message); res.status(500).json({ error: 'Could not check your account. Try again.' }); }
  };
}
module.exports = { status, gate, HOURS };
