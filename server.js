require("dotenv").config();

// Warn (names only, never values) about missing optional configuration.
for (const key of ["STRIPE_TUTOR_PRICE_ID", "STRIPE_STUDENT_PRICE_ID", "STRIPE_WEBHOOK_SECRET", "IMGBB_API_KEY", "CLIENT_ORIGIN"]) {
  if (!process.env[key]) console.warn(`Warning: ${key} is not set; related features will be unavailable.`);
}
const express = require("express");
const cors = require("cors");
const db = require("./src/db");

const app = express();
const PORT = process.env.PORT || 5000;
// Built-in defaults keep local dev and production working even if the
// CLIENT_ORIGIN env var is missing/misconfigured on the host; env values add.
const allowedOrigins = [...new Set([
  "http://localhost:3000",
  "https://mentor-lagbe-client-zeta.vercel.app",
  ...(process.env.CLIENT_ORIGIN || process.env.CLIENT_URL || "").split(",").map((o) => o.trim()).filter(Boolean),
])];

const corsOptions = {
  // Disallowed origins: proceed WITHOUT CORS headers (callback(null, false))
  // instead of erroring — an error here produced a 500 with no
  // Access-Control-Allow-Origin header, which browsers report as a CORS
  // failure on every request, including preflight.
  origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin)),
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
};
app.use(cors(corsOptions));
// Explicit preflight handling before any router/auth middleware.
app.options(/.*/, cors(corsOptions));

// Payments router first: its webhook route uses a raw body parser before JSON parsing.
app.use("/api", require("./src/routes/payments"));
app.use(express.json({ limit: "1mb" }));
app.use("/api", require("./src/routes/tuitions"));
app.use("/api", require("./src/routes/applications"));
app.use("/api", require("./src/routes/users"));
app.use("/api", require("./src/routes/upload"));
app.use("/api", require("./src/routes/admin"));

app.get("/", (req, res) => res.send("MentorLagbe API"));
app.get("/api/health", (req, res) => res.json({ success: true, message: "MentorLagbe Server is Running" }));

app.use((req, res) => res.status(404).json({ success: false, message: "API route not found." }));
app.use((error, req, res, next) => {
  console.error("Server error:", error);
  if (res.headersSent) return next(error);
  res.status(500).json({ success: false, message: "Internal server error." });
});

db.connectDB()
  .then(() => {
    const httpServer = app.listen(PORT, () => console.log(`MentorLagbe Server running at http://localhost:${PORT}`));
    const shutdown = (signal) => {
      console.log(`${signal} received, shutting down...`);
      httpServer.close(async () => {
        try { await db.client.close(); } catch { /* already closed */ }
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10000).unref();
    };
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  })
  .catch((error) => { console.error("Server startup failed:", error); process.exit(1); });
