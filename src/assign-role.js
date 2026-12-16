// Safe manual role assignment for EXISTING accounts (backend-only process).
// Usage: node src/assign-role.js user@example.com student|tutor|admin
// Writes the trusted role to BOTH the BetterAuth `user` doc and the app `users` doc.
require("dotenv").config();
const db = require("./db");

(async () => {
  const email = (process.argv[2] || "").trim().toLowerCase();
  const role = (process.argv[3] || "").trim().toLowerCase();
  if (!email || !["student", "tutor", "admin"].includes(role)) {
    console.error("Usage: node src/assign-role.js user@example.com student|tutor|admin");
    process.exit(1);
  }
  await db.connectDB();
  const ba = await db.baUsers.findOne({ email });
  if (!ba) { console.error(`No registered user found for ${email}. Register first, then assign a role.`); process.exit(1); }
  await db.syncAppUser(ba);
  await db.updateUserEverywhere(email, { role });
  // Normalize legacy BA docs: fill missing phone/bio with "", preserve a valid plan.
  await db.baUsers.updateOne(
    { email },
    { $set: { phone: typeof ba.phone === "string" ? ba.phone : "", bio: typeof ba.bio === "string" ? ba.bio : "", plan: ba.plan === "pro" ? "pro" : "free" } }
  );
  const app = await db.users.findOne({ email });
  const baAfter = await db.baUsers.findOne({ email });
  console.log(`${email} role set to "${role}" (BetterAuth user.role=${baAfter.role}, app users.role=${app.role}, plan=${app.plan}).`);
  console.log("User should log out and back in to refresh session casing.");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
