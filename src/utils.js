const { ObjectId } = require("mongodb");

const isValidId = (id) => typeof id === "string" && ObjectId.isValid(id);
const escapeRegex = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const validText = (v) => typeof v === "string" && v.trim().length > 0;
const errorResponse = (res, status, message) => res.status(status).json({ success: false, message });
const ok = (res, data, status = 200) => res.status(status).json({ success: true, ...data });

function parsePagination(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 9));
  return { page, limit, skip: (page - 1) * limit };
}

// DTO for application user records (never expose BA internals/secrets).
function publicUser(u) {
  if (!u) return u;
  return {
    _id: u._id, id: u._id, name: u.name || "", email: u.email, image: u.image || "",
    role: u.role || "student", phone: u.phone || "", bio: u.bio || "",
    plan: u.plan === "pro" ? "pro" : "free",
    bookmarkedTuitionIds: u.bookmarkedTuitionIds || [],
    roleConfirmed: u.roleConfirmed !== false,
    isDisabled: u.isDisabled === true,
    createdAt: u.createdAt,
  };
}

const SUBJECTS = ["Mathematics", "Physics", "Chemistry", "Biology", "Programming", "IELTS", "English", "ICT", "Accounting", "Economics"];

function validateTuitionBody(body, { partial = false } = {}) {
  const fields = ["title", "subject", "classLevel", "mode", "location", "description"];
  const out = {};
  for (const f of fields) {
    if (body[f] !== undefined) {
      if (!validText(body[f])) return { error: `${f} is required.` };
      out[f] = body[f].trim();
    } else if (!partial) return { error: `${f} is required.` };
  }
  if (out.mode !== undefined && !["Online", "Offline"].includes(out.mode)) return { error: "Mode must be Online or Offline." };
  if (body.monthlyFee !== undefined) {
    const fee = Number(body.monthlyFee);
    if (!Number.isFinite(fee) || fee <= 0) return { error: "Monthly fee must be a positive number." };
    out.monthlyFee = fee;
  } else if (!partial) return { error: "Monthly fee is required." };
  if (body.daysPerWeek !== undefined) {
    const d = Number(body.daysPerWeek);
    if (!Number.isInteger(d) || d < 1 || d > 7) return { error: "Days per week must be between 1 and 7." };
    out.daysPerWeek = d;
  } else if (!partial) return { error: "Days per week is required." };
  if (body.bannerImage !== undefined) out.bannerImage = typeof body.bannerImage === "string" ? body.bannerImage.trim() : "";
  return { value: out };
}

module.exports = { isValidId, escapeRegex, validText, errorResponse, ok, parsePagination, publicUser, SUBJECTS, validateTuitionBody };
