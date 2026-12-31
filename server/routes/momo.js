// Automatic mobile money with pawaPay. Off until PAWAPAY_TOKEN is set.
// Access is only given after we ask pawaPay ourselves and it says COMPLETED for the right amount.
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { User, MomoPayment } = require('../models');
const { PayInfo, TutorPayment, TutorAccess, TutorFee } = require('../models/tutorpay');
const { auth } = require('../middleware/auth');
const { tutorFeeExpiry, addMonths } = require('../services/access');

const FEE_AMOUNT = 20;
const PROVIDERS = { MTN: 'MTN_MOMO_ZMB', Airtel: 'AIRTEL_OAPI_ZMB', Zamtel: 'ZAMTEL_ZMB' };
const enabled = () => !!process.env.PAWAPAY_TOKEN;
// Student fees go to the school's pawaPay account, so the school must then pay the tutor. Switched on by choice.
const forStudents = () => enabled() && process.env.PAWAPAY_STUDENTS === '1';
const base = () => process.env.PAWAPAY_URL || (process.env.PAWAPAY_SANDBOX === '1' ? 'https://api.sandbox.pawapay.io' : 'https://api.pawapay.io');
const call = async (path, body) => {
  const r = await fetch(base() + path, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(25000),
    headers: { Authorization: 'Bearer ' + process.env.PAWAPAY_TOKEN, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error('pawaPay ' + r.status + ' ' + JSON.stringify(d).slice(0, 200));
  return d;
};
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const safe = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[momo]', e.message);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Mobile money is not answering. Try again in a moment.' });
});
const phone = v => { const d = String(v || '').replace(/\D/g, '').replace(/^0/, '260'); return /^260\d{9}$/.test(d) ? d : ''; };

async function grant(p, io) {
  const now = new Date();
  if (p.purpose === 'fee') {
    const cur = await tutorFeeExpiry(p.user_id), exp = addMonths(cur && cur > now ? cur : now, p.months);
    await TutorFee.create({ tutor_id: p.user_id, amount: p.amount, months: p.months, method: 'Mobile money (automatic)', transaction_id: p.deposit_id.toUpperCase(), status: 'approved', reviewed_at: now, expires_at: exp, admin_note: 'Confirmed by pawaPay' });
    io?.to('user_' + p.user_id).emit('tutor_fee_approved', { expires_at: exp });
  } else {
    const key = { student_id: p.user_id, tutor_id: p.tutor_id, subject_id: p.subject_id };
    const cur = await TutorAccess.findOne(key), exp = addMonths(cur && cur.expires_at > now ? cur.expires_at : now, p.months);
    const paid = await TutorPayment.create({ ...key, amount: p.amount, months: p.months, method: 'Mobile money (automatic, paid to school)', transaction_id: p.deposit_id.toUpperCase(), status: 'approved', reviewed_at: now, expires_at: exp });
    await TutorAccess.findOneAndUpdate(key, { ...key, expires_at: exp, expiry_notified: false, last_payment_id: paid._id }, { upsert: true, new: true });
    const tutor = await User.findById(p.tutor_id);
    io?.to('user_' + p.user_id).emit('access_granted', { tutor_id: p.tutor_id, subject_id: p.subject_id, tutor_name: tutor?.name || 'your tutor', expires_at: exp });
    io?.to('user_' + p.tutor_id).emit('new_tutor_payment', { _id: paid._id, amount: p.amount, months: p.months, subject_id: p.subject_id });
  }
}

async function settle(p, io) {
  if (p.status !== 'pending') return p.status;
  const d = await call('/deposits/' + p.deposit_id);
  const found = Array.isArray(d) ? d.find(x => x.depositId === p.deposit_id) : null;
  if (!found) {
    if (Date.now() - new Date(p.createdAt) < 15 * 60000) return 'pending';
    await MomoPayment.updateOne({ _id: p._id, status: 'pending' }, { status: 'failed', note: 'Never reached pawaPay' });
    return 'failed';
  }
  if (found.status === 'FAILED') { await MomoPayment.updateOne({ _id: p._id, status: 'pending' }, { status: 'failed', note: found.failureReason?.failureMessage || 'Payment failed or was cancelled' }); return 'failed'; }
  if (found.status !== 'COMPLETED') return 'pending';
  if (found.currency !== 'ZMW' || Number(found.requestedAmount) !== p.amount || (found.depositedAmount != null && Number(found.depositedAmount) < p.amount)) return 'pending';
  // only the request that flips "pending" gives access, so it can never be given twice
  const won = await MomoPayment.findOneAndUpdate({ _id: p._id, status: 'pending' }, { status: 'completed' });
  if (won) {
    try { await grant(p, io); }
    catch (e) { await MomoPayment.updateOne({ _id: p._id }, { status: 'pending' }); throw e; }
  }
  return 'completed';
}

router.get('/config', auth, (req, res) => res.json({ fee: enabled(), students: forStudents() }));

router.post('/pay', auth, safe(async (req, res) => {
  const b = req.body || {}, months = Math.min(Math.max(parseInt(b.months) || 1, 1), 12), number = phone(b.phone), correspondent = PROVIDERS[b.provider];
  if (!number) throw bad('Enter the mobile money number, e.g. 097 1234567');
  if (!correspondent) throw bad('Choose MTN, Airtel or Zamtel');
  const p = { deposit_id: crypto.randomUUID(), status: 'pending', user_id: req.user._id, months, phone: number, provider: b.provider };
  if (b.purpose === 'fee') {
    if (!enabled() || req.user.role !== 'tutor' || !req.user.approved) throw bad('Automatic payment is not available', 403);
    Object.assign(p, { purpose: 'fee', amount: FEE_AMOUNT * months });
  } else {
    if (!forStudents() || req.user.role !== 'student') throw bad('Automatic payment is not available', 403);
    const subject_id = Number(b.subject_id);
    const info = /^[a-f0-9]{24}$/i.test(b.tutor_id || '') && await PayInfo.findOne({ tutor_id: b.tutor_id, active: true });
    const entry = info && ((info.subject_prices?.length ? info.subject_prices : (info.subjects || []).map(id => ({ subject_id: id, price: info.price_per_month })))).find(x => Number(x.subject_id) === subject_id);
    if (!entry || !(await tutorFeeExpiry(b.tutor_id))) throw bad('This tutor is not taking payments for that subject');
    Object.assign(p, { purpose: 'subject', tutor_id: b.tutor_id, subject_id, amount: Math.ceil(entry.price * months) });
  }
  const since = new Date(Date.now() - 2 * 60000);
  if (await MomoPayment.findOne({ user_id: req.user._id, status: 'pending', createdAt: { $gt: since } })) throw bad('A payment is already waiting on your phone. Approve it or wait two minutes.', 409);
  await MomoPayment.create(p);
  const d = await call('/deposits', { depositId: p.deposit_id, amount: String(p.amount), currency: 'ZMW', country: 'ZMB', correspondent, payer: { type: 'MSISDN', address: { value: number } },
    customerTimestamp: new Date().toISOString(), statementDescription: 'Ken Excel' });
  if (d.status !== 'ACCEPTED') {
    await MomoPayment.updateOne({ deposit_id: p.deposit_id }, { status: 'failed', note: d.rejectionReason?.rejectionMessage || d.status });
    throw bad(d.rejectionReason?.rejectionMessage || 'The network did not accept the payment', 422);
  }
  res.status(201).json({ id: p.deposit_id, amount: p.amount });
}));

router.get('/status/:id', auth, safe(async (req, res) => {
  const p = await MomoPayment.findOne({ deposit_id: String(req.params.id), user_id: req.user._id });
  if (!p) throw bad('Payment not found', 404);
  const status = await settle(p, req.app.get('io'));
  res.json({ status, note: status === 'failed' ? (await MomoPayment.findOne({ _id: p._id })).note : '' });
}));
// pawaPay's callback only tells us to look; we still ask pawaPay for the truth
router.post('/callback', safe(async (req, res) => {
  const p = await MomoPayment.findOne({ deposit_id: String(req.body?.depositId || '') });
  if (p && enabled()) await settle(p, req.app.get('io'));
  res.json({ ok: true });
}));

// Payments approved after the person closed the app are picked up here
router.sweep = async io => {
  if (!enabled()) return;
  for (const p of await MomoPayment.find({ status: 'pending' }).limit(50)) await settle(p, io).catch(e => console.warn('[momo]', e.message));
};
module.exports = router;
