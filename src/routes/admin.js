const express = require("express");
const db = require("../db");
const { verifyAdmin } = require("../middleware");
const { isValidId, escapeRegex, errorResponse, ok, parsePagination, publicUser } = require("../utils");
const { ObjectId } = require("mongodb");

const router = express.Router();

router.get("/admin/stats", verifyAdmin, async (req, res) => {
  try {
    const activeOnly = { isDisabled: { $ne: true } };
    const [totalUsers, tutors, students, pending, approved, payments] = await Promise.all([
      db.users.countDocuments(activeOnly), db.users.countDocuments({ ...activeOnly, role: "tutor" }), db.users.countDocuments({ ...activeOnly, role: "student" }),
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

async function setApproval(req, res, { toStatus, fromStatuses, label }) {
  try {
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid tuition ID.");
    const tuition = await db.tuitions.findOne({ _id: new ObjectId(req.params.id) });
    if (!tuition) return errorResponse(res, 404, "Tuition not found.");
    if (fromStatuses && !fromStatuses.includes(tuition.approvalStatus)) {
      return errorResponse(res, 409, `Cannot ${label} a tuition that is currently ${tuition.approvalStatus}.`);
    }
    await db.tuitions.updateOne(
      { _id: tuition._id },
      { $set: { approvalStatus: toStatus, updatedAt: new Date() } }
    );
    ok(res, { message: `Tuition ${label}d successfully.` });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to update tuition status."); }
}
router.post("/admin/tuitions/:id/approve", verifyAdmin, (req, res) => setApproval(req, res, { toStatus: "approved", fromStatuses: ["pending", "rejected"], label: "approve" }));
router.post("/admin/tuitions/:id/reject", verifyAdmin, (req, res) => setApproval(req, res, { toStatus: "rejected", fromStatuses: ["pending", "approved"], label: "reject" }));
router.post("/admin/tuitions/:id/revoke", verifyAdmin, (req, res) => setApproval(req, res, { toStatus: "rejected", fromStatuses: ["approved"], label: "revoke" }));
router.post("/admin/tuitions/:id/reinstate", verifyAdmin, (req, res) => setApproval(req, res, { toStatus: "approved", fromStatuses: ["rejected"], label: "reinstate" }));

router.post("/admin/tuitions/:id/reopen", verifyAdmin, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid tuition ID.");
    const tuition = await db.tuitions.findOne({ _id: new ObjectId(req.params.id) });
    if (!tuition) return errorResponse(res, 404, "Tuition not found.");
    if (tuition.isActive) return errorResponse(res, 409, "Tuition is already active.");
    await db.tuitions.updateOne({ _id: tuition._id }, { $set: { isActive: true, updatedAt: new Date() } });
    ok(res, { message: "Tuition reopened successfully." });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to reopen tuition."); }
});

// Soft-remove a Student/Tutor account (Admin): disable access, revoke BA
// sessions, withdraw active applications / deactivate listings. Historical
// payment records are preserved. Admins and self-removal are blocked.
router.delete("/admin/users/:id", verifyAdmin, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return errorResponse(res, 400, "Invalid user ID.");
    const targetId = new ObjectId(req.params.id);
    const target = await db.users.findOne({ _id: targetId });
    if (!target) return errorResponse(res, 404, "User not found.");
    if (target._id.toString() === req.appUser._id.toString()) return errorResponse(res, 400, "You cannot remove your own account.");
    if (target.role === "admin") return errorResponse(res, 403, "Admin accounts cannot be removed through this feature.");
    if (target.isDisabled === true) return errorResponse(res, 409, "This account has already been removed.");

    const now = new Date();
    await db.users.updateOne({ _id: targetId }, { $set: { isDisabled: true, disabledAt: now, updatedAt: now } });
    await db.baUsers.updateOne({ email: target.email }, { $set: { isDisabled: true } });

    // Revoke BetterAuth sessions (both ObjectId and string userId forms).
    await db.db.collection("session").deleteMany({ userId: { $in: [targetId, targetId.toString()] } });

    if (target.role === "student") {
      await db.applications.deleteMany({ studentEmail: target.email, status: { $in: ["pending", "accepted"] } });
    } else if (target.role === "tutor") {
      const listings = await db.tuitions.find({ tutorEmail: target.email }).project({ _id: 1 }).toArray();
      const listingIds = listings.map((t) => t._id);
      await db.tuitions.updateMany({ tutorEmail: target.email }, { $set: { isActive: false, updatedAt: now } });
      if (listingIds.length) {
        await db.applications.deleteMany({ tuitionId: { $in: listingIds }, status: { $in: ["pending", "accepted"] } });
      }
      // Best-effort Stripe subscription cancellation (historical payments stay).
      try {
        const lastPayment = await db.payments.findOne({ userEmail: target.email, stripeSubscriptionId: { $exists: true, $ne: null } }, { sort: { paidAt: -1 } });
        if (lastPayment?.stripeSubscriptionId && process.env.STRIPE_SECRET_KEY) {
          const Stripe = require("stripe");
          await new Stripe(process.env.STRIPE_SECRET_KEY).subscriptions.cancel(lastPayment.stripeSubscriptionId);
        }
      } catch (e) { console.warn("Stripe subscription cancel skipped:", e.message); }
    }
    ok(res, { message: "User removed successfully." });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to remove user."); }
});

router.get("/admin/transactions", verifyAdmin, async (req, res) => {
  try {
    const transactions = await db.payments.find({}).sort({ paidAt: -1 }).toArray();
    ok(res, { transactions, revenue: transactions.filter((t) => t.paymentStatus === "paid").reduce((s, t) => s + (Number(t.amount) || 0), 0) });
  } catch (e) { console.error(e); errorResponse(res, 500, "Failed to fetch transactions."); }
});

module.exports = router;
