const express = require("express");
const db = require("../db");
const { verifyAdmin } = require("../middleware");
const { isValidId, escapeRegex, errorResponse, ok, parsePagination, publicUser } = require("../utils");
const { ObjectId } = require("mongodb");

const router = express.Router();

router.get("/admin/stats", verifyAdmin, async (req, res) => {
  try {
    const [totalUsers, tutors, students, pending, approved, payments] = await Promise.all([
      db.users.countDocuments({}), db.users.countDocuments({ role: "tutor" }), db.users.countDocuments({ role: "student" }),
      db.tuitions.countDocuments({ approvalStatus: "pending" }), db.tuitions.countDocuments({ approvalStatus: "approved" }),
      db.payments.find({ paymentStatus: "paid" }).toArray(),
    ]);
    ok(res, { stats: { totalUsers, tutors, students, pendingTuitions: pending, approvedTuitions: approved, revenue: payments.reduce((s, p) => s + (Number(p.amount) || 0), 0) } });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch admin stats."); }
});

router.get("/admin/users", verifyAdmin, async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const filter = {};
    const search = (req.query.search || "").trim();
    if (search) {
      const rx = { $regex: escapeRegex(search), $options: "i" };
      filter.$or = [{ name: rx }, { email: rx }];
    }
    if (req.query.role) filter.role = req.query.role;
    const [total, users] = await Promise.all([
      db.users.countDocuments(filter),
      db.users.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    ]);
    ok(res, { users: users.map(publicUser), total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch users."); }
});

router.patch("/admin/users/:id/role", verifyAdmin, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid user ID.");
    const role = req.body.role;
    if (!["student", "tutor", "admin"].includes(role)) return errorResponse(res, 400, "Invalid role.");
    const target = await db.users.findOne({ _id: new ObjectId(req.params.id) });
    if (!target) return errorResponse(res, 404, "User not found.");
    if (target._id.toString() === req.appUser._id.toString()) return errorResponse(res, 400, "You cannot change your own role.");
    await db.updateUserEverywhere(target.email, { role });
    ok(res, { message: "User role updated successfully." });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to update user role."); }
});

router.get("/admin/tuitions", verifyAdmin, async (req, res) => {
  try {
    const filter = {};
    if (req.query.status) filter.approvalStatus = req.query.status;
    if (req.query.search) { const rx = { $regex: escapeRegex(req.query.search.trim()), $options: "i" }; filter.$or = [{ title: rx }, { subject: rx }]; }
    const tuitions = await db.tuitions.find(filter).sort({ createdAt: -1 }).toArray();
    ok(res, { tuitions, count: tuitions.length });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch tuitions."); }
});

async function setApproval(req, res, status) {
  try {
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid tuition ID.");
    const r = await db.tuitions.updateOne({ _id: new ObjectId(req.params.id) }, { $set: { approvalStatus: status } });
    if (!r.matchedCount) return errorResponse(res, 404, "Tuition not found.");
    ok(res, { message: `Tuition ${status} successfully.` });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to update tuition status."); }
}
router.post("/admin/tuitions/:id/approve", verifyAdmin, (req, res) => setApproval(req, res, "approved"));
router.post("/admin/tuitions/:id/reject", verifyAdmin, (req, res) => setApproval(req, res, "rejected"));

router.get("/admin/transactions", verifyAdmin, async (req, res) => {
  try {
    const transactions = await db.payments.find({}).sort({ paidAt: -1 }).toArray();
    ok(res, { transactions, revenue: transactions.filter((t) => t.paymentStatus === "paid").reduce((s, t) => s + (Number(t.amount) || 0), 0) });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch transactions."); }
});

module.exports = router;
