const express = require("express");
const db = require("../db");
const { verifyToken, verifyTutor, verifyAdmin } = require("../middleware");
const { isValidId, escapeRegex, validText, errorResponse, ok, parsePagination, validateTuitionBody } = require("../utils");
const { ObjectId } = require("mongodb");

const router = express.Router();
const FREE_TUTOR_LIMIT = 2;

// Public stats for homepage
router.get("/public/stats", async (req, res) => {
  try {
    const [tuitions, tutors, students, payments] = await Promise.all([
      db.tuitions.countDocuments({ approvalStatus: "approved", isActive: true }),
      db.users.countDocuments({ role: "tutor", isDisabled: { $ne: true } }),
      db.users.countDocuments({ role: "student", isDisabled: { $ne: true } }),
      db.payments.find({ paymentStatus: "paid" }).toArray(),
    ]);
    const revenue = payments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    ok(res, { stats: { tuitions, tutors, students, revenue } });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch stats."); }
});

function buildFilter(query, base = {}) {
  const filter = { ...base };
  const search = (query.search || query.title || "").trim();
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [{ title: rx }, { subject: rx }];
  }
  if (query.subject) filter.subject = { $regex: `^${escapeRegex(query.subject.trim())}$`, $options: "i" };
  if (query.classLevel) filter.classLevel = query.classLevel;
  if (query.mode) filter.mode = query.mode;
  return filter;
}

// Latest (homepage)
router.get("/tuitions/latest", async (req, res) => {
  try {
    const limit = Math.min(12, Math.max(1, parseInt(req.query.limit, 10) || 6));
    const tuitions = await db.tuitions.find({ approvalStatus: "approved", isActive: true }).sort({ createdAt: -1 }).limit(limit).toArray();
    ok(res, { tuitions, count: tuitions.length });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch tuitions."); }
});

// Public browse: server-side search/filter/pagination, approved+active only
router.get("/tuitions", async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const filter = buildFilter(req.query, { approvalStatus: "approved", isActive: true });
    const [total, tuitions] = await Promise.all([
      db.tuitions.countDocuments(filter),
      db.tuitions.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    ]);
    ok(res, { tuitions, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch tuitions."); }
});

// Tutor: my tuitions (before /:id)
router.get("/tuitions/mine", verifyTutor, async (req, res) => {
  try {
    const tuitions = await db.tuitions.find({ tutorEmail: req.appUser.email }).sort({ createdAt: -1 }).toArray();
    ok(res, { tuitions, count: tuitions.length });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch your tuitions."); }
});

router.get("/tutor/stats", verifyTutor, async (req, res) => {
  try {
    const mine = await db.tuitions.find({ tutorEmail: req.appUser.email }).toArray();
    const ids = mine.map((t) => t._id);
    const applicants = await db.applications.countDocuments({ tuitionId: { $in: ids } });
    ok(res, { stats: {
      totalPosted: mine.length,
      activeApproved: mine.filter((t) => t.approvalStatus === "approved" && t.isActive).length,
      totalApplicants: applicants,
      plan: req.appUser.plan,
    }});
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch tutor stats."); }
});

// Single tuition: public if approved+active; owner/admin any
router.get("/tuitions/:id", async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid tuition ID.");
    const tuition = await db.tuitions.findOne({ _id: new ObjectId(req.params.id) });
    if (!tuition) return errorResponse(res, 404, "Tuition not found.");
    const isPublic = tuition.approvalStatus === "approved" && tuition.isActive;
    if (!isPublic) {
      // Allow owner or admin with a token
      const authHeader = req.headers.authorization || "";
      if (authHeader.startsWith("Bearer ")) {
        try {
          await new Promise((resolve, reject) => verifyToken(req, res, (e) => (e ? reject(e) : resolve())));
          const allowed = req.appUser?.email === tuition.tutorEmail || req.appUser?.role === "admin";
          if (!allowed) return errorResponse(res, 404, "Tuition not found.");
        } catch { return errorResponse(res, 404, "Tuition not found."); }
      } else return errorResponse(res, 404, "Tuition not found.");
    }
    ok(res, { tuition });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch tuition."); }
});

// Create tuition (tutor, free limit enforced server-side)
router.post("/tuitions", verifyTutor, async (req, res) => {
  try {
    const { value, error } = validateTuitionBody(req.body);
    if (error) return errorResponse(res, 400, error);
    if (req.appUser.plan !== "pro") {
      const count = await db.tuitions.countDocuments({ tutorEmail: req.appUser.email });
      if (count >= FREE_TUTOR_LIMIT) return errorResponse(res, 403, "Free tutors can post up to 2 tuitions. Upgrade to Pro for unlimited posts.");
    }
    const doc = {
      ...value, bannerImage: value.bannerImage || "",
      tutorName: req.appUser.name, tutorEmail: req.appUser.email,
      approvalStatus: "pending", isActive: true, reviews: [], createdAt: new Date(), updatedAt: new Date(),
    };
    const r = await db.tuitions.insertOne(doc);
    ok(res, { message: "Tuition submitted for approval.", tuition: { ...doc, _id: r.insertedId } }, 201);
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to create tuition."); }
});

async function ownTuition(req, res) {
  if (!isValidId(req.params.id)) { errorResponse(res, 400, "Invalid tuition ID."); return null; }
  const tuition = await db.tuitions.findOne({ _id: new ObjectId(req.params.id), tutorEmail: req.appUser.email });
  if (!tuition) { errorResponse(res, 404, "Tuition not found or not owned by you."); return null; }
  return tuition;
}

// Edit own tuition -> returns to pending if listing fields changed (was approved)
async function updateTuition(req, res) {
  try {
    const tuition = await ownTuition(req, res); if (!tuition) return;
    const { value, error } = validateTuitionBody(req.body, { partial: true });
    if (error) return errorResponse(res, 400, error);
    if (req.body.isActive !== undefined) value.isActive = Boolean(req.body.isActive);
    if (!Object.keys(value).length) return errorResponse(res, 400, "No valid update information provided.");
    const listingChanged = ["title","subject","classLevel","mode","location","monthlyFee","daysPerWeek","description","bannerImage"].some((k) => k in value && String(value[k]) !== String(tuition[k] ?? ""));
    if (listingChanged && tuition.approvalStatus !== "pending") value.approvalStatus = "pending";
    value.updatedAt = new Date();
    await db.tuitions.updateOne({ _id: tuition._id }, { $set: value });
    ok(res, { message: listingChanged ? "Tuition updated and sent for re-approval." : "Tuition updated successfully." });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to update tuition."); }
}
router.put("/tuitions/:id", verifyTutor, updateTuition);
router.patch("/tuitions/:id", verifyTutor, updateTuition);

router.delete("/tuitions/:id", verifyTutor, async (req, res) => {
  try {
    const tuition = await ownTuition(req, res); if (!tuition) return;
    await db.tuitions.deleteOne({ _id: tuition._id });
    ok(res, { message: "Tuition deleted successfully." });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to delete tuition."); }
});

// Reviews: accepted students only, no duplicates; stored inside tuitions.reviews
router.post("/tuitions/:id/reviews", verifyToken, async (req, res) => {
  try {
    if (req.appUser.role !== "student") return errorResponse(res, 403, "Only students can review tuitions.");
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid tuition ID.");
    const tid = new ObjectId(req.params.id);
    const rating = Number(req.body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return errorResponse(res, 400, "Rating must be 1-5 stars.");
    if (!validText(req.body.comment)) return errorResponse(res, 400, "Review comment is required.");
    const app = await db.applications.findOne({ tuitionId: tid, studentEmail: req.appUser.email, status: "accepted" });
    if (!app) return errorResponse(res, 403, "Only students with an accepted application can review this tuition.");
    const tuition = await db.tuitions.findOne({ _id: tid });
    if (!tuition) return errorResponse(res, 404, "Tuition not found.");
    if ((tuition.reviews || []).some((r) => r.studentEmail === req.appUser.email)) return errorResponse(res, 409, "You have already reviewed this tuition.");
    const review = { studentName: req.appUser.name, studentEmail: req.appUser.email, rating, comment: req.body.comment.trim(), createdAt: new Date() };
    await db.tuitions.updateOne({ _id: tid }, { $push: { reviews: review } });
    ok(res, { message: "Review submitted successfully.", review }, 201);
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to submit review."); }
});

module.exports = router;
