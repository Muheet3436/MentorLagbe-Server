const express = require("express");
const db = require("../db");
const { verifyToken, verifyStudent } = require("../middleware");
const { isValidId, validText, errorResponse, ok, publicUser } = require("../utils");
const { ObjectId } = require("mongodb");

const router = express.Router();
const FREE_BOOKMARK_LIMIT = 5;

// Current trusted user profile
router.get("/me", verifyToken, async (req, res) => {
  ok(res, { user: publicUser(req.appUser) });
});

// Update own profile (role/plan never accepted here)
router.patch("/me", verifyToken, async (req, res) => {
  try {
    const fields = {};
    for (const k of ["name", "phone", "bio", "image"]) {
      if (req.body[k] !== undefined) {
        if (k !== "image" && !validText(req.body[k]) && req.body[k] !== "") return errorResponse(res, 400, `${k} cannot be empty.`);
        fields[k] = typeof req.body[k] === "string" ? req.body[k].trim() : "";
      }
    }
    if (!Object.keys(fields).length) return errorResponse(res, 400, "No valid profile fields provided.");
    await db.updateUserEverywhere(req.appUser.email, fields);
    const fresh = await db.users.findOne({ email: req.appUser.email });
    ok(res, { message: "Profile updated successfully.", user: publicUser(fresh) });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to update profile."); }
});

// Google-first-time onboarding: an authenticated Google-only user whose role
// is not yet confirmed picks Student or Tutor exactly once. Admin is never
// assignable here, and confirmed users cannot use this to change roles.
router.post("/me/onboarding", verifyToken, async (req, res) => {
  try {
    const role = req.body?.role;
    if (!["student", "tutor"].includes(role)) return errorResponse(res, 400, "Role must be student or tutor.");
    const fresh = await db.users.findOne({ email: req.appUser.email });
    if (fresh?.roleConfirmed !== false) return errorResponse(res, 409, "Your account role is already confirmed.");
    await db.updateUserEverywhere(req.appUser.email, { role });
    await db.users.updateOne({ email: req.appUser.email }, { $set: { roleConfirmed: true, updatedAt: new Date() } });
    const user = await db.users.findOne({ email: req.appUser.email });
    ok(res, { message: "Welcome to MentorLagbe.", user: publicUser(user) });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to confirm your role."); }
});

// Bookmarks (stored on users doc; no separate collection)
router.post("/bookmarks", verifyStudent, async (req, res) => {
  try {
    const { tuitionId } = req.body;
    if (!isValidId(tuitionId)) return errorResponse(res, 400, "Valid tuition ID is required.");
    const tuition = await db.tuitions.findOne({ _id: new ObjectId(tuitionId), approvalStatus: "approved", isActive: true });
    if (!tuition) return errorResponse(res, 404, "Tuition not found.");
    const current = req.appUser.bookmarkedTuitionIds || [];
    if (current.includes(tuitionId)) return errorResponse(res, 409, "Tuition already bookmarked.");
    if (req.appUser.plan !== "pro" && current.length >= FREE_BOOKMARK_LIMIT)
      return errorResponse(res, 403, "Free students can bookmark up to 5 tuitions. Upgrade to Pro for unlimited bookmarks.");
    await db.users.updateOne({ email: req.appUser.email }, { $addToSet: { bookmarkedTuitionIds: tuitionId }, $set: { updatedAt: new Date() } });
    ok(res, { message: "Tuition bookmarked.", bookmarkedTuitionIds: [...current, tuitionId] }, 201);
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to bookmark tuition."); }
});

router.delete("/bookmarks/:tuitionId", verifyStudent, async (req, res) => {
  try {
    if (!isValidId(req.params.tuitionId)) return errorResponse(res, 400, "Invalid tuition ID.");
    await db.users.updateOne({ email: req.appUser.email }, { $pull: { bookmarkedTuitionIds: req.params.tuitionId }, $set: { updatedAt: new Date() } });
    const fresh = await db.users.findOne({ email: req.appUser.email });
    ok(res, { message: "Bookmark removed.", bookmarkedTuitionIds: fresh?.bookmarkedTuitionIds || [] });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to remove bookmark."); }
});

router.get("/bookmarks/mine", verifyStudent, async (req, res) => {
  try {
    const ids = (req.appUser.bookmarkedTuitionIds || []).filter(isValidId).map((id) => new ObjectId(id));
    const tuitions = ids.length ? await db.tuitions.find({ _id: { $in: ids } }).sort({ createdAt: -1 }).toArray() : [];
    ok(res, { tuitions, bookmarkedTuitionIds: req.appUser.bookmarkedTuitionIds || [] });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch bookmarks."); }
});

module.exports = router;
