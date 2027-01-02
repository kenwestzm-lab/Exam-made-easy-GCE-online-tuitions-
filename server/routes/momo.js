// Automatic mobile money with Lenco (LENCO_API_KEY) or pawaPay (PAWAPAY_TOKEN). Off until one is set; Lenco wins if both are.
// Access is only given after we ask the provider ourselves and it confirms the right amount.
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { User, MomoPayment } = require('../models');
const { PayInfo, TutorPayment, TutorAccess, TutorFee } = require('../models/tutorpay');
const { auth } = require('../middleware/auth');
const { tutorFeeExpiry, addMonths } = require('../services/access');

const FEE_AMOUNT = 20;
const PROVIDERS = { MTN: 'MTN_MOMO_ZMB', Airtel: 'AIRTEL_OAPI_ZMB', Zamtel: 'ZAMTEL_ZMB' };
const gateway = () => process.env.LENCO_API_KEY ? 'lenco' : process.env.PAWAPAY_TOKEN ? 'pawapay' : '';
const enabled = () => !!gateway();
const hasKey = g => !!process.env[g === 'lenco' ? 'LENCO_API_KEY' : 'PAWAPAY_TOKEN'];
const testMode = g => process.env[g === 'lenco' ? 'LENCO_SANDBOX' : 'PAWAPAY_SANDBOX'] === '1';
const NAMES = { lenco: 'Lenco', pawapay: 'pawaPay' };
// Student fees go to the school's account, so the school must then pay the tutor. Switched on by choice.
const forStudents = () => enabled() && (process.env.MOMO_STUDENTS === '1' || process.env.PAWAPAY_STUDENTS === '1');
const NOT_APPROVED = "Your tutor account isn't approved yet. Send your tutor form and wait for the school to approve it, then you can pay here.";
const base = () => process.env.PAWAPAY_URL || (process.env.PAWAPAY_SANDBOX === '1' ? 'https://api.sandbox.pawapay.io' : 'https://api.pawapay.io');
const call = async (path, body) => {
  const r = await fetch(base() + path, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(25000),
    headers: { Authorization: 'Bearer ' + process.env.PAWAPAY_TOKEN, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error('pawaPay ' + r.status + ' ' + JSON.stringify(d).slice(0, 200)), { http: r.status });
  return d;
};
const lenco = async (path, body) => {
  const url = process.env.LENCO_URL || (testMode('lenco') ? 'https://sandbox.lenco.co/access/v2' : 'https://api.lenco.co/access/v2');
  const r = await fetch(url + path, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(25000),
    headers: { Authorization: 'Bearer ' + process.env.LENCO_API_KEY.trim(), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d?.status) throw Object.assign(new Error('Lenco ' + r.status + ' ' + JSON.stringify(d).slice(0, 200)), { http: r.status, reply: d?.message || '' });
  return d.data;
};
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const safe = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[momo]', e.message);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Mobile money is not answering. Try again in a moment.' });
});
const phone = v => { const d = String(v || '').replace(/\D/g, '').replace(/^0/, '260'); return /^260\d{9}$/.test(d) ? d : ''; };

async function grant(p, io) {
  const now = new Date(), name = NAMES[p.gateway || 'pawapay'];
  if (p.purpose === 'fee') {
    const cur = await tutorFeeExpiry(p.user_id), exp = addMonths(cur && cur > now ? cur : now, p.months);
    await TutorFee.create({ tutor_id: p.user_id, amount: p.amount, months: p.months, method: 'Mobile money (automatic)', transaction_id: p.deposit_id.toUpperCase(), status: 'approved', reviewed_at: now, expires_at: exp, admin_note: (testMode(p.gateway || 'pawapay') ? 'TEST payment (sandbox, no real money). ' : '') + 'Confirmed by ' + name });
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

const fail = (p, note) => MomoPayment.updateOne({ _id: p._id, status: 'pending' }, { status: 'failed', note });

// Ask the provider what happened: { done }, { failed: why }, { missing } or {} for still waiting
async function ask(p) {
  if (p.gateway === 'lenco') {
    let d;
    try { d = await lenco('/collections/status/' + p.deposit_id); }
    catch (e) { if (e.http === 404 || /not found/i.test(e.reply || '')) return { missing: true }; throw e; }
    if (!d || d.reference !== p.deposit_id) return {};
    if (d.status === 'failed') return { failed: d.reasonForFailure };
    return { done: d.status === 'successful' && d.currency === 'ZMW' && Number(d.amount) === p.amount };
  }
  const d = await call('/deposits/' + p.deposit_id);
  const found = Array.isArray(d) ? d.find(x => x.depositId === p.deposit_id) : null;
  if (!found) return { missing: true };
  if (found.status === 'FAILED') return { failed: found.failureReason?.failureMessage };
  return { done: found.status === 'COMPLETED' && found.currency === 'ZMW' && Number(found.requestedAmount) === p.amount && (found.depositedAmount == null || Number(found.depositedAmount) >= p.amount) };
}

async function settle(p, io) {
  if (p.status !== 'pending') return p.status;
  if (!hasKey(p.gateway || 'pawapay')) return 'pending';
  const a = await ask(p);
  if (a.missing) {
    if (Date.now() - new Date(p.createdAt) < 15 * 60000) return 'pending';
    await fail(p, 'Never reached ' + NAMES[p.gateway || 'pawapay']);
    return 'failed';
  }
  if ('failed' in a) { await fail(p, a.failed || 'Payment failed or was cancelled'); return 'failed'; }
  if (!a.done) return 'pending';
  // only the request that flips "pending" gives access, so it can never be given twice
  const won = await MomoPayment.findOneAndUpdate({ _id: p._id, status: 'pending' }, { status: 'completed' });
  if (won) {
    try { await grant(p, io); }
    catch (e) { await MomoPayment.updateOne({ _id: p._id }, { status: 'pending' }); throw e; }
  }
  return 'completed';
}

// Sends the prompt to the phone. Returns the reason if the provider turned it down.
async function charge(p) {
  try {
    if (p.gateway === 'lenco') {
      const d = await lenco('/collections/mobile-money', { amount: p.amount, reference: p.deposit_id, phone: '0' + p.phone.slice(3), operator: p.provider.toLowerCase(), country: 'zm', bearer: 'merchant' });
      return d?.status === 'failed' ? d.reasonForFailure || 'The network did not accept the payment' : '';
    }
    const d = await call('/deposits', { depositId: p.deposit_id, amount: String(p.amount), currency: 'ZMW', country: 'ZMB', correspondent: PROVIDERS[p.provider], payer: { type: 'MSISDN', address: { value: p.phone } },
      customerTimestamp: new Date().toISOString(), statementDescription: 'Ken Excel' });
    return d.status === 'ACCEPTED' ? '' : d.rejectionReason?.rejectionMessage || 'The network did not accept the payment';
  } catch (e) {
    // A clear "no" closes the payment. A timeout stays pending, because the prompt may have gone out.
    if (e.http >= 500 || !e.http) throw e;
    console.error('[momo]', e.message);
    await fail(p.record, 'Refused by ' + NAMES[p.gateway]);
    throw bad(e.reply || 'Mobile money refused the request. Please tell the school.', 422);
  }
}

router.get('/config', auth, (req, res) => {
  const waiting = req.user.role === 'tutor' && !req.user.approved;
  res.json({ fee: enabled() && !waiting, students: forStudents(), feeNote: enabled() && waiting ? NOT_APPROVED : '' });
});

router.post('/pay', auth, safe(async (req, res) => {
  const b = req.body || {}, months = Math.min(Math.max(parseInt(b.months) || 1, 1), 12), number = phone(b.phone);
  if (!number) throw bad('Enter the mobile money number, e.g. 097 1234567');
  if (!PROVIDERS[b.provider]) throw bad('Choose MTN, Airtel or Zamtel');
  const p = { deposit_id: crypto.randomUUID(), status: 'pending', user_id: req.user._id, months, phone: number, provider: b.provider, gateway: gateway() };
  if (b.purpose === 'fee') {
    if (!enabled()) throw bad('Automatic payment is not available', 403);
    if (req.user.role !== 'tutor') throw bad('Only a tutor account can pay the membership fee. Sign in as the tutor and try again.', 403);
    if (!req.user.approved) throw bad(NOT_APPROVED, 403);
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
  const record = await MomoPayment.create(p);
  const refused = await charge({ ...p, record });
  if (refused) { await fail(record, refused); throw bad(refused, 422); }
  res.status(201).json({ id: p.deposit_id, amount: p.amount });
}));

router.get('/status/:id', auth, safe(async (req, res) => {
  const p = await MomoPayment.findOne({ deposit_id: String(req.params.id), user_id: req.user._id });
  if (!p) throw bad('Payment not found', 404);
  const status = await settle(p, req.app.get('io'));
  res.json({ status, note: status === 'failed' ? (await MomoPayment.findOne({ _id: p._id })).note : '' });
}));
// A callback (webhook) only tells us to look; we still ask the provider for the truth
router.post('/callback', safe(async (req, res) => {
  const p = await MomoPayment.findOne({ deposit_id: String(req.body?.data?.reference || req.body?.depositId || '') });
  if (p) await settle(p, req.app.get('io'));
  res.json({ ok: true });
}));

// Payments approved after the person closed the app are picked up here
router.sweep = async io => {
  if (!enabled()) return;
  for (const p of await MomoPayment.find({ status: 'pending' }).limit(50)) await settle(p, io).catch(e => console.warn('[momo]', e.message));
};
module.exports = router;
