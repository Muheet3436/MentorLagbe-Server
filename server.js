require("dotenv").config();
const express = require("express");
const cors = require("cors");
const db = require("./src/db");

const app = express();
const PORT = process.env.PORT || 5000;
const allowedOrigins = (process.env.CLIENT_ORIGIN || process.env.CLIENT_URL || "http://localhost:3000")
  .split(",").map((o) => o.trim()).filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error("Not allowed by CORS"));
  },
  credentials: true,
}));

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
    app.listen(PORT, () => console.log(`MentorLagbe Server running at http://localhost:${PORT}`));
  })
  .catch((error) => { console.error("Server startup failed:", error); process.exit(1); });
