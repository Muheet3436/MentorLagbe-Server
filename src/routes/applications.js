const express = require("express");
const db = require("../db");
const { verifyStudent, verifyTutor } = require("../middleware");
const { isValidId, validText, errorResponse, ok } = require("../utils");
const { ObjectId } = require("mongodb");

const router = express.Router();

// Apply (student only)
router.post("/applications", verifyStudent, async (req, res) => {
  try {
    const { tuitionId, studentPhone, preferredSchedule, studentNote } = req.body;
    if (!isValidId(tuitionId)) return errorResponse(res, 400, "Valid tuition ID is required.");
    if (!validText(studentPhone) || !validText(preferredSchedule)) return errorResponse(res, 400, "Phone number and preferred schedule are required.");
    const tuition = await db.tuitions.findOne({ _id: new ObjectId(tuitionId), approvalStatus: "approved", isActive: true });
    if (!tuition) return errorResponse(res, 404, "Tuition not found or not available for application.");
    const existing = await db.applications.findOne({ tuitionId: tuition._id, studentEmail: req.appUser.email });
    if (existing) return errorResponse(res, 409, "You have already applied for this tuition.");
    const doc = {
      tuitionId: tuition._id, tuitionTitle: tuition.title, subject: tuition.subject, monthlyFee: tuition.monthlyFee,
      tutorEmail: tuition.tutorEmail, studentName: req.appUser.name, studentEmail: req.appUser.email,
      studentPhone: studentPhone.trim(), preferredSchedule: preferredSchedule.trim(),
      studentNote: typeof studentNote === "string" ? studentNote.trim() : "",
      status: "pending", appliedAt: new Date(),
    };
    try {
      const r = await db.applications.insertOne(doc);
      ok(res, { message: "Application submitted successfully.", application: { ...doc, _id: r.insertedId } }, 201);
    } catch (e) {
      if (e.code === 11000) return errorResponse(res, 409, "You have already applied for this tuition.");
      throw e;
    }
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to submit application."); }
});

// Student: my applications + stats
router.get("/applications/mine", verifyStudent, async (req, res) => {
  try {
    const applications = await db.applications.find({ studentEmail: req.appUser.email }).sort({ appliedAt: -1 }).toArray();
    // enrich tutor name
    const emails = [...new Set(applications.map((a) => a.tutorEmail))];
    const tutors = await db.users.find({ email: { $in: emails } }).project({ email: 1, name: 1, image: 1 }).toArray();
    const map = Object.fromEntries(tutors.map((t) => [t.email, t]));
    const enriched = applications.map((a) => ({ ...a, tutorName: map[a.tutorEmail]?.name || "", tutorImage: map[a.tutorEmail]?.image || "" }));
    ok(res, { applications: enriched, count: enriched.length });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch applications."); }
});

router.get("/student/stats", verifyStudent, async (req, res) => {
  try {
    const apps = await db.applications.find({ studentEmail: req.appUser.email }).toArray();
    ok(res, { stats: {
      totalApplied: apps.length,
      accepted: apps.filter((a) => a.status === "accepted").length,
      pending: apps.filter((a) => a.status === "pending").length,
      plan: req.appUser.plan,
      bookmarks: (req.appUser.bookmarkedTuitionIds || []).length,
    }});
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch student stats."); }
});

// Cancel own pending application
router.delete("/applications/:id", verifyStudent, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid application ID.");
    const app = await db.applications.findOne({ _id: new ObjectId(req.params.id), studentEmail: req.appUser.email });
    if (!app) return errorResponse(res, 404, "Application not found.");
    if (app.status !== "pending") return errorResponse(res, 400, "Only pending applications can be cancelled.");
    await db.applications.deleteOne({ _id: app._id });
    ok(res, { message: "Application cancelled successfully." });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to cancel application."); }
});

// Tutor: applications received for own tuitions
router.get("/applications/tutor", verifyTutor, async (req, res) => {
  try {
    const mine = await db.tuitions.find({ tutorEmail: req.appUser.email }).project({ _id: 1 }).toArray();
    const filter = { tuitionId: { $in: mine.map((t) => t._id) } };
    if (req.query.tuitionId && isValidId(req.query.tuitionId)) filter.tuitionId = new ObjectId(req.query.tuitionId);
    if (req.query.status) filter.status = req.query.status;
    const applications = await db.applications.find(filter).sort({ appliedAt: -1 }).toArray();
    ok(res, { applications, count: applications.length });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch applicants."); }
});

// Tutor: remove an accepted student from their tuition batch only
// (account stays active; the application record is withdrawn).
router.delete("/applications/tutor/:id", verifyTutor, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid application ID.");
    const app = await db.applications.findOne({ _id: new ObjectId(req.params.id), tutorEmail: req.appUser.email, status: "accepted" });
    if (!app) return errorResponse(res, 404, "Accepted application not found for your tuition.");
    await db.applications.deleteOne({ _id: app._id });
    ok(res, { message: "Student removed from this tuition batch." });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to remove student from tuition."); }
});

// Tutor: accept/reject applicant (own tuition only)
router.patch("/applications/:id/status", verifyTutor, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid application ID.");
    const status = req.body.status;
    if (!["accepted", "rejected"].includes(status)) return errorResponse(res, 400, "Status must be accepted or rejected.");
    const app = await db.applications.findOne({ _id: new ObjectId(req.params.id), tutorEmail: req.appUser.email });
    if (!app) return errorResponse(res, 404, "Application not found for your tuition.");
    await db.applications.updateOne({ _id: app._id }, { $set: { status } });
    ok(res, { message: `Application ${status}.` });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to update application."); }
});

module.exports = router;
