const { MongoClient, ObjectId } = require("mongodb");

// MentorLagbe must always use the `mentorlagbe` database (never the legacy `booknook` DB).
const DB_NAME = process.env.DB_NAME || "mentorlagbe";
if (DB_NAME !== "mentorlagbe") {
  throw new Error(`Invalid DB_NAME "${DB_NAME}": MentorLagbe requires DB_NAME=mentorlagbe.`);
}

const client = new MongoClient(process.env.MONGODB_URI);
let db;
let usersCollection, baUsersCollection, accountsCollection, tuitionsCollection, applicationsCollection, paymentsCollection;

async function connectDB() {
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is missing from .env");
  await client.connect();
  db = client.db(DB_NAME);
  usersCollection = db.collection("users");
  // BetterAuth mongo-adapter internal collection (identity/auth only).
  baUsersCollection = db.collection("user");
  accountsCollection = db.collection("account");
  tuitionsCollection = db.collection("tuitions");
  applicationsCollection = db.collection("applications");
  paymentsCollection = db.collection("payments");

  await tuitionsCollection.createIndex({ approvalStatus: 1, isActive: 1, createdAt: -1 });
  await tuitionsCollection.createIndex({ tutorEmail: 1, createdAt: -1 });
  await tuitionsCollection.createIndex({ subject: 1, classLevel: 1, mode: 1 });
  try {
    await applicationsCollection.createIndex(
      { tuitionId: 1, studentEmail: 1 },
      { unique: true, name: "unique_application_per_student_tuition" }
    );
  } catch (e) { console.warn("Application unique index warning:", e.message); }
  await applicationsCollection.createIndex({ studentEmail: 1, appliedAt: -1 });
  await applicationsCollection.createIndex({ tutorEmail: 1, appliedAt: -1 });
  await usersCollection.createIndex({ email: 1 }, { unique: true, sparse: true });
  await usersCollection.createIndex({ role: 1 });
  try { await paymentsCollection.createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true }); } catch (e) { console.warn(e.message); }
  try { await paymentsCollection.createIndex({ transactionId: 1 }, { unique: true, sparse: true }); } catch (e) { console.warn(e.message); }
  console.log("Application: MentorLagbe");
  console.log(`Connected Database: ${DB_NAME}`);
  console.log("MongoDB Connection: Successful");
}

const VALID_ROLES = ["student", "tutor", "admin"];

// Sync BetterAuth identity doc into the application `users` collection.
// Role resolution (existing records): NEVER auto-downgrade. An authoritative
// promotion recorded in EITHER collection (manual DB operation or trusted
// script) wins: admin > tutor > student. The BA `update-user` endpoint cannot
// change role/plan (stripped in the Next route handler), so a higher BA role
// here can only come from an authorized database operation.
// First-ever sync (no app record yet): BA admin is never trusted; only
// student/tutor from the validated signup are honored.
async function syncAppUser(baUser) {
  if (!baUser?.email) return null;
  const existing = await usersCollection.findOne({ email: baUser.email });
  const appRole = VALID_ROLES.includes(existing?.role) ? existing.role : null;
  const baRole = VALID_ROLES.includes(baUser.role) ? baUser.role : null;
  let resolvedRole;
  if (existing) {
    resolvedRole =
      appRole === "admin" || baRole === "admin" ? "admin"
      : appRole === "tutor" || baRole === "tutor" ? "tutor"
      : appRole || baRole || "student";
  } else {
    resolvedRole = baRole === "tutor" ? "tutor" : "student";
  }
  // Role confirmation (Google onboarding): email/password signups chose a role
  // at registration (confirmed). Google-only accounts must pick Student/Tutor
  // on the onboarding page before their role is confirmed. Admins are always
  // confirmed (promoted only via trusted backend operations).
  let roleConfirmed;
  if (existing?.roleConfirmed === true || resolvedRole === "admin") {
    roleConfirmed = true;
  } else if (existing?.roleConfirmed === false) {
    roleConfirmed = false;
  } else if (accountsCollection && baUser._id) {
    const accts = await accountsCollection
      .find({ userId: { $in: [baUser._id.toString(), baUser._id] } })
      .project({ providerId: 1 })
      .toArray()
      .catch(() => []);
    const providers = accts.map((a) => a.providerId);
    roleConfirmed = !(providers.includes("google") && !providers.includes("credential"));
  } else {
    roleConfirmed = true;
  }
  const now = new Date();
  const doc = {
    email: baUser.email,
    name: baUser.name || existing?.name || "",
    image: baUser.image || existing?.image || "",
    role: resolvedRole,
    phone: existing?.phone || baUser.phone || "",
    bio: existing?.bio || baUser.bio || "",
    plan: existing?.plan === "pro" ? "pro" : "free",
    bookmarkedTuitionIds: existing?.bookmarkedTuitionIds || [],
    isDisabled: existing?.isDisabled === true,
    disabledAt: existing?.disabledAt || null,
    roleConfirmed,
    createdAt: existing?.createdAt || baUser.createdAt || now,
    updatedAt: now,
  };
  if (existing) {
    await usersCollection.updateOne({ _id: existing._id }, { $set: doc });
    // Self-heal: trusted app role/plan win over any divergent BetterAuth value
    // (e.g. a direct BA update-user attempt). Rewrite the BA doc to match.
    if (baUser.role !== doc.role || baUser.plan !== doc.plan) {
      await baUsersCollection.updateOne({ email: baUser.email }, { $set: { role: doc.role, plan: doc.plan } });
    }
    return { ...existing, ...doc, _id: existing._id };
  }
  const _id = baUser._id instanceof ObjectId ? baUser._id : new ObjectId();
  await usersCollection.insertOne({ _id, ...doc });
  if (baUser.role !== doc.role || baUser.plan !== doc.plan) {
    await baUsersCollection.updateOne({ email: baUser.email }, { $set: { role: doc.role, plan: doc.plan } });
  }
  return { _id, ...doc };
}

// Write trusted changes (role/plan/profile) to both BA user and app users.
async function updateUserEverywhere(email, fields) {
  await usersCollection.updateOne({ email }, { $set: { ...fields, updatedAt: new Date() } }, { upsert: true });
  const baFields = {};
  for (const k of ["name", "image", "role", "plan", "phone", "bio", "isDisabled"]) if (k in fields) baFields[k] = fields[k];
  if (Object.keys(baFields).length) await baUsersCollection.updateOne({ email }, { $set: baFields });
}

module.exports = {
  connectDB, client, ObjectId,
  syncAppUser, updateUserEverywhere,
  get users() { return usersCollection; },
  get baUsers() { return baUsersCollection; },
  get accounts() { return accountsCollection; },
  get tuitions() { return tuitionsCollection; },
  get applications() { return applicationsCollection; },
  get payments() { return paymentsCollection; },
  get db() { return db; },
};
