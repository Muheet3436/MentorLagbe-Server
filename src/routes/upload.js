const express = require("express");
const multer = require("multer");
const { verifyToken } = require("../middleware");
const { errorResponse, ok } = require("../utils");

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (["image/jpeg", "image/png", "image/gif", "image/webp"].includes(file.mimetype)) cb(null, true);
    else cb(new Error("Only JPG, PNG, GIF or WEBP images are allowed."));
  },
});

// POST /api/upload/image (multipart, field: image) -> ImgBB hosted URL. Key stays server-side.
router.post("/upload/image", verifyToken, (req, res) => {
  upload.single("image")(req, res, async (err) => {
    if (err) return errorResponse(res, 400, err.message || "Image upload failed.");
    try {
      if (!req.file) return errorResponse(res, 400, "Image file is required.");
      if (!process.env.IMGBB_API_KEY) return errorResponse(res, 503, "Image upload is not configured on the server.");
      const form = new FormData();
      form.append("image", new Blob([req.file.buffer], { type: req.file.mimetype }), req.file.originalname || "image.jpg");
      const resp = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(process.env.IMGBB_API_KEY)}`, { method: "POST", body: form });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.data?.url) return errorResponse(res, 502, data?.error?.message || "ImgBB upload failed.");
      ok(res, { url: data.data.url, displayUrl: data.data.display_url || data.data.url }, 201);
    } catch (e) { console.error("ImgBB error:", e.message); errorResponse(res, 502, "Image upload failed. Please try again."); }
  });
});

module.exports = router;
