const mongoose = require('mongoose');
const { Schema } = mongoose;

// USER
const UserSchema = new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true },
  password: { type: String, required: true },
  role: { type: String, enum: ['student','tutor','admin'], default: 'student' },
  approved: { type: Boolean, default: false },
  phone: String, grade: String, province: String, bio: String,
  subjects: [Number],
  avatar: String, avatarUrl: String,
  is_online: { type: Boolean, default: false },
  last_seen: { type: Date, default: Date.now },
  blocked_users: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  notifications_enabled: { type: Boolean, default: true },
  token_after: Date, // logins made before this are signed out
  resetToken: String,
  resetTokenExpiry: Date,
  trial_ends: Date,
}, { timestamps: true });

// TUTOR APPLICATION: filled by the tutor, reviewed by the admin before approval
const TutorAppSchema = new Schema({
  user_id: { type: Schema.Types.ObjectId, ref: 'User', unique: true },
  status: { type: String, default: 'pending' }, // pending | approved | rejected
  qualification: String, institution: String, year: Number, experience: Number,
  subjects: [Number], grades: [String], town: String, province: String, about: String,
  referee_name: String, referee_phone: String,
  photo_url: String, certificate_url: String, certificate_type: String,
  note: String, submitted_at: Date, reviewed_at: Date,
}, { timestamps: true });

// EDUCATION FEED: nothing is public until the admin approves it
const PostSchema = new Schema({
  author_id: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  shared_from: Schema.Types.ObjectId, text: String, media_url: String, media_type: String, media_id: String,
  status: { type: String, default: 'pending', index: true }, note: String,
}, { timestamps: true });
const PostCommentSchema = new Schema({
  post_id: { type: Schema.Types.ObjectId, index: true }, author_id: { type: Schema.Types.ObjectId, ref: 'User' },
  text: String, status: { type: String, default: 'pending', index: true },
}, { timestamps: true });
const PostLikeSchema = new Schema({ post_id: { type: Schema.Types.ObjectId, index: true }, user_id: Schema.Types.ObjectId });
const PostReportSchema = new Schema({ post_id: Schema.Types.ObjectId, user_id: Schema.Types.ObjectId }, { timestamps: true });
// What a person chooses to show on their profile
// Official syllabus text the admin uploads; the AI follows it
const SyllabusSchema = new Schema({ subject_id: { type: Number, index: true }, grade: String, title: String, text: String }, { timestamps: true });
// Automatic mobile money payments
const MomoSchema = new Schema({
  deposit_id: { type: String, unique: true }, user_id: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  purpose: String, tutor_id: Schema.Types.ObjectId, subject_id: Number, months: Number, amount: Number,
  phone: String, gateway: { type: String, default: 'pawapay' },
  provider: String, status: { type: String, default: 'pending', index: true }, note: String,
}, { timestamps: true });
const ProfileSchema = new Schema({ user_id: { type: Schema.Types.ObjectId, unique: true }, about: String, school: String, town: String, show: [String] });

// SUBSCRIPTION
const SubSchema = new Schema({
  student_id: { type: Schema.Types.ObjectId, ref: 'User' },
  subject_id: Number,
  status: { type: String, default: 'active' },
  payment_status: { type: String, default: 'pending' },
  expires_at: Date,
}, { timestamps: true });

// PAYMENT
const PaySchema = new Schema({
  student_id: { type: Schema.Types.ObjectId, ref: 'User' },
  subject_id: Number,
  amount: Number, months: Number, method: String,
  transaction_id: String, receipt_url: String,
  status: { type: String, default: 'pending' },
  admin_note: String,
}, { timestamps: true });

// MATERIAL
const MatSchema = new Schema({
  title: { type: String, required: true },
  description: String, subject_id: Number,
  type: String, file_url: String, size: String,
  premium: { type: Boolean, default: true },
  downloads: { type: Number, default: 0 },
  text_status: String,
  text_tries: { type: Number, default: 0 },
  tutor_id: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

// ASSIGNMENT
const AsnSchema = new Schema({
  title: { type: String, required: true },
  description: String, subject_id: Number,
  due_date: String, max_marks: Number,
  file_url: String,
  tutor_id: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

// SUBMISSION
const SubAsnSchema = new Schema({
  assignment_id: { type: Schema.Types.ObjectId, ref: 'Assignment' },
  student_id: { type: Schema.Types.ObjectId, ref: 'User' },
  content: String, file_url: String,
  status: { type: String, default: 'submitted' },
  grade: String, marks: Number, feedback: String,
}, { timestamps: true });

// TEST
const TestSchema = new Schema({
  title: { type: String, required: true },
  subject_id: Number, duration: Number,
  tutor_id: { type: Schema.Types.ObjectId, ref: 'User' },
  is_mock_exam: { type: Boolean, default: false },
  is_ecz_paper: { type: Boolean, default: false },
  year: Number,
  paper_number: Number,
  grade: String,
  solutions_pdf_url: String,
}, { timestamps: true });

// QUESTION
const QSchema = new Schema({
  test_id: { type: Schema.Types.ObjectId, ref: 'Test' },
  type: { type: String, enum: ['mcq','truefalse','short'] },
  question: String, options: [String],
  answer: String, explanation: String,
}, { timestamps: true });

// TEST RESULT
const ResSchema = new Schema({
  test_id: { type: Schema.Types.ObjectId, ref: 'Test' },
  student_id: { type: Schema.Types.ObjectId, ref: 'User' },
  subject_id: Number,
  answers: Schema.Types.Mixed,
  score: Number, total: Number, percent: Number,
  time_taken_seconds: Number,
  is_mock_exam: { type: Boolean, default: false },
}, { timestamps: true });

// LIVE CLASS
const LiveSchema = new Schema({
  title: { type: String, required: true },
  subject_id: Number,
  scheduled_date: String, scheduled_time: String,
  description: String, meet_link: String, recording_url: String,
  status: { type: String, default: 'upcoming' },
  presenter_type: { type: String, default: 'human' },
  ai_character: { type: String, default: 'ken' },
  class_type: { type: String, default: 'whiteboard' },
  lesson_topic: String, lesson_script: String,
  auto_start: { type: Boolean, default: false },
  delivery: { type: String, enum: ['classic','audio','meet'], default: 'classic' },
  whiteboard_data: Schema.Types.Mixed,
  tutor_id: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

// MESSAGE
const MsgSchema = new Schema({
  sender_id: { type: Schema.Types.ObjectId, ref: 'User' },
  receiver_id: { type: Schema.Types.ObjectId, ref: 'User' },
  subject_id: Number, content: String, image_url: String,
  group_id: { type: String, default: null },
  reply_to: {
    msg_id: String,
    sender_name: String,
    content: String,
    is_voice: { type: Boolean, default: false }
  },
  type: { type: String, default: 'direct' },
  is_read: { type: Boolean, default: false },
  read_at: Date,
}, { timestamps: true });

// ANNOUNCEMENT
const AnnSchema = new Schema({
  title: String, content: String,
  important: { type: Boolean, default: false },
  author_id: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

// GROUP CHAT
const GroupSchema = new Schema({
  name: { type: String, required: true, trim: true },
  bio: { type: String, default: '' },
  photo: { type: String, default: '' },
  members: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  admins: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  pending_requests: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  created_by: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
// AI Token Schema
const AITokenSchema = new Schema({
  student_id: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  free_used: { type: Number, default: 0 },      // free questions used (max 5)
  paid_tokens: { type: Number, default: 0 },    // paid tokens available
  total_used: { type: Number, default: 0 },     // total questions ever asked
}, { timestamps: true });

// AI Token Payment Schema
const AIPaySchema = new Schema({
  student_id: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  plan: { type: String, enum: ['basic','standard','premium'], default: 'basic' },
  tokens: { type: Number, required: true },     // tokens to add on approval
  amount: { type: Number, required: true },     // ZMW amount paid
  method: { type: String },
  transaction_id: { type: String },
  receipt_url: { type: String },
  status: { type: String, enum: ['pending','approved','rejected'], default: 'pending' },
  admin_note: { type: String },
}, { timestamps: true });

LiveSchema.add({ lesson_image_url: String, lesson_image_explanation: String, lesson_diagrams: [{ url: String, caption: String, page: Number }] });
LiveSchema.add({ lesson_tables: { type: Array, default: [] } });

LiveSchema.add({ live_since: Date });
LiveSchema.pre(['findOneAndUpdate', 'updateOne', 'updateMany'], function () {
  const u = this.getUpdate() || {};
  const st = u.status !== undefined ? u.status : (u.$set && u.$set.status);
  if (st === 'live') { const set = Object.assign({}, u.$set || {}, { live_since: new Date() }); this.setUpdate(Object.assign({}, u, { $set: set })); }
});

module.exports = {
  Post: mongoose.model('Post', PostSchema),
  PostComment: mongoose.model('PostComment', PostCommentSchema),
  PostLike: mongoose.model('PostLike', PostLikeSchema),
  PostReport: mongoose.model('PostReport', PostReportSchema),
  Profile: mongoose.model('Profile', ProfileSchema),
  Syllabus: mongoose.model('Syllabus', SyllabusSchema),
  MomoPayment: mongoose.model('MomoPayment', MomoSchema),
  TutorApplication: mongoose.model('TutorApplication', TutorAppSchema),
  User: mongoose.model('User', UserSchema),
  Subscription: mongoose.model('Subscription', SubSchema),
  Payment: mongoose.model('Payment', PaySchema),
  Material: mongoose.model('Material', MatSchema),
  Assignment: mongoose.model('Assignment', AsnSchema),
  Submission: mongoose.model('Submission', SubAsnSchema),
  Test: mongoose.model('Test', TestSchema),
  Question: mongoose.model('Question', QSchema),
  Result: mongoose.model('Result', ResSchema),
  LiveClass: mongoose.model('LiveClass', LiveSchema),
  Message: mongoose.model('Message', MsgSchema),
  Announcement: mongoose.model('Announcement', AnnSchema),
  AIToken: mongoose.model('AIToken', AITokenSchema),
  AIPayment: mongoose.model('AIPayment', AIPaySchema),
  Group: mongoose.model('Group', GroupSchema),
};
