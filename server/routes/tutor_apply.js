// Tutors apply here. Nobody becomes an approved tutor until the admin has read the application.
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const { Readable } = require('stream');
const { User, TutorApplication } = require('../models');
const { auth, adminOnly } = require('../middleware/auth');
const { uploadToCloudinary } = require('../config/cloudinary');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 2 } })
  .fields([{ name: 'photo', maxCount: 1 }, { name: 'certificate', maxCount: 1 }]);
const files = (req, res, next) => upload(req, res, e => e ? res.status(400).json({ error: e.code === 'LIMIT_FILE_SIZE' ? 'Each file must be 5MB or smaller' : 'Could not read the files' }) : next());

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const safe = fn => (req, res) => fn(req, res).catch(e => {
  if (!e.status) console.error('[tutor-apply]', e.message);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong. Please try again.' });
});
const text = (v, n) => String(v || '').trim().slice(0, n);
const list = v => { try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch { return []; } };
// Checks the file really is what it claims to be
const kind = b => b.slice(0, 4).toString() === '%PDF' ? 'application/pdf'
  : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg'
  : b.slice(1, 4).toString() === 'PNG' ? 'image/png'
  : b.slice(8, 12).toString() === 'WEBP' ? 'image/webp' : '';

// The signed-in tutor, or null for a new applicant
async function who(req) {
  const t = (req.headers.authorization || '').split(' ')[1];
  if (!t) return null;
  try { return await User.findById(jwt.verify(t, process.env.JWT_SECRET || 'peacemindset_secret').id); }
  catch { throw bad('Your sign in has expired. Sign in again.', 401); }
}

function details(b) {
  const d = {
    qualification: text(b.qualification, 120), institution: text(b.institution, 160), year: Number(b.year), experience: Number(b.experience),
    subjects: list(b.subjects).map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 8),
    grades: list(b.grades).map(g => text(g, 20)).slice(0, 10),
    town: text(b.town, 60), province: text(b.province, 40), about: text(b.about, 1200),
    referee_name: text(b.referee_name, 80), referee_phone: text(b.referee_phone, 30),
  };
  if (!d.qualification || !d.institution) throw bad('Enter your qualification and where you got it');
  if (!(d.year >= 1960 && d.year <= new Date().getFullYear())) throw bad('Enter the year you qualified');
  if (!(b.experience !== '' && d.experience >= 0 && d.experience <= 60)) throw bad('Enter your years of teaching experience');
  if (!d.subjects.length) throw bad('Choose at least one subject you teach');
  if (!d.grades.length) throw bad('Choose at least one grade you teach');
  if (!d.town || !d.province) throw bad('Enter your town and province');
  if (d.about.length < 40) throw bad('Tell us about yourself in at least 40 characters');
  if (!d.referee_name || d.referee_phone.replace(/\D/g, '').length < 9) throw bad('Give a referee with a phone number');
  return d;
}

router.post('/', files, safe(async (req, res) => {
  const b = req.body || {};
  let user = await who(req);
  if (user && user.role !== 'tutor') throw bad('This account is not a tutor account. Sign out and apply with a different email.', 403);
  if (user && user.approved) throw bad('Your tutor account is already approved');
  const had = user && await TutorApplication.findOne({ user_id: user._id });

  let account;
  if (!user) {
    account = { name: text(b.name, 80), email: text(b.email, 120).toLowerCase(), phone: text(b.phone, 30), password: String(b.password || '') };
    if (account.name.length < 3) throw bad('Enter your full name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email)) throw bad('Enter a valid email address');
    if (account.phone.replace(/\D/g, '').length < 9) throw bad('Enter your phone or WhatsApp number');
    if (account.password.length < 6) throw bad('Password needs at least 6 characters');
    if (await User.findOne({ email: account.email })) throw bad('That email is already registered. Sign in, then finish your application.');
  }
  const d = details(b);

  const given = { photo: req.files?.photo?.[0], certificate: req.files?.certificate?.[0] };
  for (const [name, label] of [['photo', 'a photo of yourself'], ['certificate', 'your certificate']]) {
    const f = given[name];
    if (!f) { if (!had?.[name + '_url']) throw bad('Attach ' + label); continue; }
    const type = kind(f.buffer);
    if (!type || (name === 'photo' && type === 'application/pdf')) throw bad(name === 'photo' ? 'The photo must be a JPG or PNG picture' : 'The certificate must be a PDF, JPG or PNG');
    const r = await uploadToCloudinary(f.buffer, 'peace-mindset/tutor-applications', 'image');
    if (!r.secure_url) throw bad('File storage is not set up. Please contact the school.', 503);
    d[name + '_url'] = r.secure_url;
    if (name === 'certificate') d.certificate_type = type;
  }

  if (!user) user = await User.create({ name: account.name, email: account.email, phone: account.phone, password: await bcrypt.hash(account.password, 10),
    role: 'tutor', approved: false, province: d.province, subjects: d.subjects });
  else await User.updateOne({ _id: user._id }, { subjects: d.subjects, province: d.province });

  const set = { ...d, user_id: user._id, status: 'pending', note: '', submitted_at: new Date(), reviewed_at: null };
  if (had) await TutorApplication.updateOne({ user_id: user._id }, set);
  else await TutorApplication.create(set);
  req.app.get('io')?.to('admins').emit('tutor_application', { name: user.name });
  res.status(201).json({ token: jwt.sign({ id: user._id }, process.env.JWT_SECRET || 'peacemindset_secret', { expiresIn: '90d' }) });
}));

const show = a => { const o = a.toObject ? a.toObject() : { ...a }; const has = { photo: !!o.photo_url, certificate: !!o.certificate_url }; delete o.photo_url; delete o.certificate_url; return { ...o, has }; };

router.get('/mine', auth, safe(async (req, res) => {
  const a = await TutorApplication.findOne({ user_id: req.user._id });
  res.json({ approved: !!req.user.approved, application: a ? show(a) : null });
}));

// Admin: every application, plus waiting tutors who have not filled the form
router.get('/', auth, adminOnly, safe(async (req, res) => {
  const apps = await TutorApplication.find().sort('-submitted_at');
  const users = await User.find({ role: 'tutor' });
  const byId = new Map(users.map(u => [String(u._id), u]));
  const person = u => ({ _id: u._id, name: u.name, email: u.email, phone: u.phone });
  const have = new Set(apps.map(a => String(a.user_id)));
  res.json({
    applications: apps.filter(a => byId.has(String(a.user_id))).map(a => ({ ...show(a), user: person(byId.get(String(a.user_id))) })),
    noForm: users.filter(u => !u.approved && !have.has(String(u._id))).map(person),
  });
}));

router.get('/:id/file/:which', auth, adminOnly, safe(async (req, res) => {
  const a = await TutorApplication.findById(req.params.id);
  const url = a && ['photo', 'certificate'].includes(req.params.which) && a[req.params.which + '_url'];
  if (!url) throw bad('File not found', 404);
  const r = await fetch(url);
  if (!r.ok) throw bad('Could not fetch the file', 502);
  res.setHeader('Content-Type', req.params.which === 'certificate' ? a.certificate_type : r.headers.get('content-type') || 'image/jpeg');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  Readable.fromWeb(r.body).on('error', () => res.destroy()).pipe(res);
}));

router.put('/:id', auth, adminOnly, safe(async (req, res) => {
  const { decision } = req.body || {}, note = text(req.body?.note, 500);
  if (!['approve', 'reject'].includes(decision)) throw bad('Choose approve or reject');
  if (decision === 'reject' && !note) throw bad('Write the reason so the tutor can fix it');
  const a = await TutorApplication.findById(req.params.id);
  if (!a) throw bad('Application not found', 404);
  await TutorApplication.updateOne({ _id: a._id }, { status: decision === 'approve' ? 'approved' : 'rejected', note, reviewed_at: new Date() });
  await User.updateOne({ _id: a.user_id }, decision === 'approve' ? { approved: true, subjects: a.subjects } : { approved: false });
  res.json({ ok: true });
}));

module.exports = router;
