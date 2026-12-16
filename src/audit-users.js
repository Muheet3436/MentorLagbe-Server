// READ-ONLY audit of role/plan integrity across BetterAuth `user` and app `users`.
// Usage: node src/audit-users.js   (never guesses roles; only reports)
require("dotenv").config();
const db = require("./db");

(async () => {
  await db.connectDB();
  const baUsers = await db.baUsers.find({}).toArray();
  const appUsers = await db.users.find({}).toArray();
  const appByEmail = Object.fromEntries(appUsers.map((u) => [u.email, u]));
  const validRoles = ["student", "tutor", "admin"];
  console.log(`BetterAuth users: ${baUsers.length}`);
  for (const u of baUsers) {
    const issues = [];
    if (!validRoles.includes(u.role)) issues.push(`role=${u.role ?? "(missing)"}`);
    if (!["free", "pro"].includes(u.plan)) issues.push(`plan=${u.plan ?? "(missing)"}`);
    if (!("phone" in u)) issues.push("phone missing");
    if (!("bio" in u)) issues.push("bio missing");
    const app = appByEmail[u.email];
    if (!app) issues.push("no app users record yet (created on first authenticated API call)");
    else if (app.role !== u.role) issues.push(`role mismatch BA=${u.role} app=${app.role}`);
    console.log(`- ${u.email}: role=${u.role ?? "(missing)"} plan=${u.plan ?? "(missing)"}${issues.length ? " ⚠ " + issues.join("; ") : " OK"}`);
  }
  const baEmails = new Set(baUsers.map((u) => u.email));
  const seedOnly = appUsers.filter((u) => !baEmails.has(u.email));
  console.log(`App users without a BetterAuth identity (seed profiles): ${seedOnly.length}${seedOnly.length ? " — " + seedOnly.map((u) => `${u.email}(${u.role})`).join(", ") : ""}`);
  const invalid = appUsers.filter((u) => !validRoles.includes(u.role) || !["free", "pro"].includes(u.plan));
  console.log(`App users with invalid role/plan: ${invalid.length}`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
