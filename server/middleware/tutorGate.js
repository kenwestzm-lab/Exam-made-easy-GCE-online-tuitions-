const { auth } = require('./auth');
const { tutorFeeExpiry } = require('../services/access');
const ID = '[a-f0-9]{24}';
const BLOCKED = [
  /^\/api\/materials(\/|$)/, /^\/api\/assignments(\/|$)/, /^\/api\/tests(\/|$)/, /^\/api\/pdf(\/|$)/,
  /^\/api\/ai\/(generate-questions|generate-test|extract-pdf)\/?$/,
  new RegExp('^/api/classroom/' + ID + '/(run|prepare|script|quiz-draft|quiz)/?$'),
  /^\/api\/tutor-pay\/my-details\/?$/
];
const APPROVE = new RegExp('^/api/tutor-pay/' + ID + '/(approve|reject)/?$');
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const MSG = 'Your K20 monthly membership fee is unpaid or expired, so your tutor account is closed. Pay the membership fee to open it again.';
module.exports = function tutorGate(req, res, next) {
  if (SAFE.has(req.method)) return next();
  const p = req.originalUrl.split('?')[0];
  const hit = BLOCKED.some(r => r.test(p)) || (process.env.TUTOR_GATE_ALLOW_APPROVE !== '1' && APPROVE.test(p));
  if (!hit) return next();
  auth(req, res, async () => {
    try {
      if (!req.user || req.user.role !== 'tutor') return next();
      if (await tutorFeeExpiry(req.user._id)) return next();
      res.status(402).json({ error: MSG, code: 'TUTOR_FEE_REQUIRED' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
