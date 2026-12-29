const express = require('express');
const router = express.Router();
const { Material } = require('../models');
const { auth, tutorOrAdmin } = require('../middleware/auth');
const { requireTutorFee } = require('../middleware/tutorFee');
const { activeKeys, accessKey, studentHasAccess, tutorFeeExpiry } = require('../services/access');
const { upload, uploadToCloudinary, getViewUrl, getDownloadUrl } = require('../config/cloudinary');

const knowledge = require('../services/knowledge');
const { Readable } = require('stream');

// The storage address is never sent to phones, so files cannot be fetched around the rules
const clean = (m, extra) => { const o = m.toObject ? m.toObject() : { ...m }; delete o.file_url; return { ...o, ...extra }; };

// View: students need a paid subscription for that tutor and subject. Approved tutors may view everything.
async function canView(user, m) {
  if (user.role === 'admin') return true;
  if (user.role === 'tutor') return !!user.approved || String(m.tutor_id) === String(user._id);
  return !!m.tutor_id && (await studentHasAccess(user._id, m.tutor_id, m.subject_id));
}
// Download: tutors also need their membership fee paid
async function canDownload(user, m) {
  if (user.role === 'tutor') return !!(await tutorFeeExpiry(user._id)) && canView(user, m);
  return canView(user, m);
}

router.get('/', auth, async (req, res) => {
  try {
    const mats = await Material.find().sort('-createdAt');
    const u = req.user;
    if (u.role === 'admin') return res.json(mats.map(m => clean(m, { locked: false, can_download: true })));
    if (u.role === 'tutor') {
      const paid = !!(await tutorFeeExpiry(u._id));
      return res.json(mats.map(m => clean(m, { locked: !u.approved && String(m.tutor_id) !== String(u._id), can_download: paid })));
    }
    const ok = new Set(await activeKeys(u._id));
    res.json(mats.map(m => {
      const open = !!m.tutor_id && ok.has(accessKey(m.tutor_id, m.subject_id));
      return clean(m, { locked: !open, can_download: open });
    }));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Search inside the files this person is allowed to open
router.get('/search', auth, async (req, res) => {
  try {
    const hits = await knowledge.search(req.user, req.query.q, { materialId: req.query.in, limit: 30 });
    res.json(hits.map(h => {
      const words = String(req.query.q).toLowerCase().split(/\s+/);
      const i = Math.max(0, ...words.map(w => h.text.toLowerCase().indexOf(w)));
      return { material_id: h.material_id, title: h.title, type: h.type, page: h.page, at: h.at, snippet: h.text.slice(Math.max(0, i - 60), i + 120) };
    }));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Readable text of Word and PowerPoint files, so they open inside the website
router.get('/:id/pages', auth, async (req, res) => {
  try {
    const m = await Material.findById(req.params.id);
    if (!m) return res.status(404).json({ error: 'Not found' });
    if (!(await canView(req.user, m))) return denied(res, req.user);
    res.json(await knowledge.Text().find({ material_id: m._id }).sort({ page: 1, _id: 1 }).select('page text -_id').lean());
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/', auth, tutorOrAdmin, requireTutorFee, upload.single('file'), async (req, res) => {
  try {
    const { title, description, subject_id, type, premium } = req.body;
    if (req.user.role === 'tutor' && (req.user.subjects || []).length && !req.user.subjects.includes(Number(subject_id))) return res.status(403).json({ error: 'You can only use subjects you teach' });
    

    let file_url = '', size = '';
    if (req.file) {
      const rType = ['video','audio'].includes(type) ? 'video'
        : ['pptx','word'].includes(type) ? 'raw'
        : 'image';
      const r = await uploadToCloudinary(req.file.buffer, 'peace-mindset/materials', rType);
      file_url = r.secure_url;
      size = req.file.size > 1024*1024 ? Math.round(req.file.size/1024/1024)+'MB' : Math.round(req.file.size/1024)+'KB';
    }
    const m = await Material.create({ title, description, subject_id: Number(subject_id), type, premium: premium !== 'false', file_url, size, tutor_id: req.user._id });
    if (m.file_url) knowledge.queue(m);
    res.status(201).json(clean(m));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Streams the file. "Range" requests are passed on, which iPhones need to play video.
async function proxyMaterial(m, req, res, disposition) {
  const range = req.headers.range;
  const response = await fetch(m.file_url, { headers: range ? { Range: range } : {} });
  if (!response.ok) throw new Error('Could not fetch file');
  const EXT = { pdf: ['application/pdf', 'pdf'], word: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
    pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'] };
  const upstream = response.headers.get('content-type') || 'application/octet-stream';
  const [mime, ext] = EXT[m.type] || [upstream, (m.file_url.match(/\.([a-z0-9]+)$/i) || [])[1] || upstream.split('/')[1] || 'bin'];
  res.status(response.status);
  res.setHeader('Content-Type', mime);
  for (const h of ['content-length', 'content-range', 'accept-ranges']) if (response.headers.get(h)) res.setHeader(h, response.headers.get(h));
  res.setHeader('Content-Disposition', disposition + '; filename="' + (m.title || 'file').replace(/[^a-z0-9]/gi, '_') + '.' + ext + '"');
  res.setHeader('Cache-Control', 'private, no-store');
  Readable.fromWeb(response.body).on('error', () => res.destroy()).pipe(res);
}

const denied = (res, user) => res.status(user.role === 'tutor' ? 402 : 403)
  .json({ error: user.role === 'tutor' ? 'Pay your monthly membership fee to download' : 'Locked. Subscribe to this tutor for this subject to unlock.', code: 'LOCKED' });

router.get('/:id/view', auth, async (req, res) => {
  try {
    const m = await Material.findById(req.params.id);
    if (!m?.file_url) return res.status(404).send('File not found');
    if (!(await canView(req.user, m))) return denied(res, req.user);
    await proxyMaterial(m, req, res, 'inline');
  } catch(e) { res.status(500).send(e.message); }
});

router.get('/:id/download', auth, async (req, res) => {
  try {
    const m = await Material.findById(req.params.id);
    if (!m?.file_url) return res.status(404).json({ error: 'File not found' });
    if (!(await canDownload(req.user, m))) return denied(res, req.user);
    await Material.updateOne({ _id: m._id }, { $inc: { downloads: 1 } });
    await proxyMaterial(m, req, res, 'attachment');
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/:id/download', auth, async (req, res) => {
  try {
    const m0 = await Material.findById(req.params.id);
    if (!m0) return res.status(404).json({ error: 'Not found' });
    if (!(await canDownload(req.user, m0))) return denied(res, req.user);
    const m = await Material.findByIdAndUpdate(req.params.id, { $inc: { downloads: 1 } }, { new: true });
    res.json({ downloads: m.downloads });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// A tutor can delete only their own material; admin can delete any
router.delete('/:id', auth, tutorOrAdmin, requireTutorFee, async (req, res) => {
  try {
    const filter = { _id: req.params.id };
    if (req.user.role === 'tutor') filter.tutor_id = req.user._id;
    const r = await Material.deleteOne(filter);
    if (!r.deletedCount) return res.status(404).json({ error: 'Not found or not yours' });
    await knowledge.remove(req.params.id);
    res.json({ success: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
