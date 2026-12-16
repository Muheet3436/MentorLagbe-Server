// Promote an existing registered user to admin.
// Usage: node src/make-admin.js user@example.com
require("dotenv").config();
const db = require("./db");

(async () => {
  const email = (process.argv[2] || "").trim().toLowerCase();
  if (!email) { console.error("Usage: node src/make-admin.js user@example.com"); process.exit(1); }
  await db.connectDB();
  const ba = await db.baUsers.findOne({ email });
  if (!ba) { console.error(`No registered user found for ${email}. Register first, then run this.`); process.exit(1); }
  await db.syncAppUser(ba);
  await db.updateUserEverywhere(email, { role: "admin" });
  console.log(`${email} is now an admin. Log out and log back in to refresh the session role.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
