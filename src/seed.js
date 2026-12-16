// Development-only seed data. Usage: node src/seed.js --confirm
// Creates clearly-labelled seed tutors/student, 12 approved tuitions and sample applications.
require("dotenv").config();
const db = require("./db");

if (!process.argv.includes("--confirm")) {
  console.error("Refusing to seed without --confirm. Run: node src/seed.js --confirm");
  process.exit(1);
}
if (process.env.NODE_ENV === "production") {
  console.error("Seed script is development-only and refuses to run in production.");
  process.exit(1);
}

const TUTORS = [
  { name: "Seed Tutor — Arif Rahman", email: "seed-tutor-1@mentorlagbe.local", subject: "Mathematics" },
  { name: "Seed Tutor — Nusrat Jahan", email: "seed-tutor-2@mentorlagbe.local", subject: "Physics" },
  { name: "Seed Tutor — Tanvir Hasan", email: "seed-tutor-3@mentorlagbe.local", subject: "Programming" },
  { name: "Seed Tutor — Sadia Afrin", email: "seed-tutor-4@mentorlagbe.local", subject: "IELTS" },
];
const STUDENT = { name: "Seed Student", email: "seed-student@mentorlagbe.local" };

const IMG = (id) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=1200&q=70`;
const TUITIONS = [
  ["SSC Higher Mathematics — Evening Batch", "Mathematics", "Class 9-10", "Offline", "Mirpur 10, Dhaka", 2500, 3, IMG("photo-1635372722656-389f8a94b20c"), 0],
  ["HSC Physics Problem Solving Circle", "Physics", "Class 11-12", "Online", "Zoom", 3000, 2, IMG("photo-1636466497217-26a8cbeaf0aa"), 1],
  ["Web Programming Bootcamp for Beginners", "Programming", "Class 11-12", "Online", "Google Meet", 4500, 4, IMG("photo-1498050108023-c5249f4df085"), 2],
  ["IELTS Academic Writing Sprint", "IELTS", "IELTS / Adults", "Online", "Zoom", 6000, 2, IMG("photo-1456513080510-7bf3a84b82f8"), 3],
  ["Class 8 Mathematics Foundation", "Mathematics", "Class 6-8", "Offline", "Uttara, Dhaka", 1800, 3, IMG("photo-1509228468518-180dd4864904"), 0],
  ["Organic Chemistry Crash Course", "Chemistry", "Class 11-12", "Offline", "Dhanmondi, Dhaka", 3200, 2, IMG("photo-1532634922-cae0b8c1b6e1"), 1],
  ["Python for Class 9-10 ICT", "Programming", "Class 9-10", "Online", "Google Meet", 2800, 2, IMG("photo-1526379095098-d400fd0bf935"), 2],
  ["IELTS Speaking Partner Practice", "IELTS", "IELTS / Adults", "Online", "Zoom", 3500, 2, IMG("photo-1522202176988-66273c2fd55f"), 3],
  ["Class 10 General Math Revision", "Mathematics", "Class 9-10", "Online", "Zoom", 2000, 3, IMG("photo-1596495578065-6e0763fa1178"), 0],
  ["HSC Physics — Mechanics Deep Dive", "Physics", "Class 11-12", "Offline", "Chattogram", 3400, 2, IMG("photo-1635070041078-e363dbe005cb"), 1],
  ["C Programming from Zero", "Programming", "University", "Online", "Google Meet", 3000, 3, IMG("photo-1555066931-4365d14bab8c"), 2],
  ["Chemistry for Class 6-8 Curiosity Club", "Chemistry", "Class 6-8", "Offline", "Banani, Dhaka", 2200, 2, IMG("photo-1603126857599-f6e157fa2fe6"), 1],
];

(async () => {
  await db.connectDB();
  const now = new Date();
  for (const t of TUTORS) {
    await db.users.updateOne(
      { email: t.email },
      { $set: { name: t.name, email: t.email, image: "", role: "tutor", phone: "", bio: "Seed tutor profile (development data).", plan: "pro", bookmarkedTuitionIds: [], updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
  }
  await db.users.updateOne(
    { email: STUDENT.email },
    { $set: { name: STUDENT.name, email: STUDENT.email, image: "", role: "student", phone: "", bio: "Seed student profile (development data).", plan: "free", bookmarkedTuitionIds: [], updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true }
  );

  let inserted = 0;
  const ids = [];
  for (let i = 0; i < TUITIONS.length; i++) {
    const [title, subject, classLevel, mode, location, monthlyFee, daysPerWeek, bannerImage, ti] = TUITIONS[i];
    const tutor = TUTORS[ti];
    const existing = await db.tuitions.findOne({ title, tutorEmail: tutor.email });
    if (existing) { ids.push(existing._id); continue; }
    const r = await db.tuitions.insertOne({
      title, subject, classLevel, mode, location, monthlyFee, daysPerWeek, bannerImage,
      description: `Seed listing: ${title}. A small-group, mentor-led batch focused on concept clarity and weekly practice. (Development seed data.)`,
      tutorName: tutor.name, tutorEmail: tutor.email,
      approvalStatus: "approved", isActive: true, reviews: [], createdAt: new Date(now.getTime() - (TUITIONS.length - i) * 3600e3),
    });
    ids.push(r.insertedId); inserted++;
  }

  // Sample applications for the seed student (first 3 tuitions; middle one accepted)
  for (let i = 0; i < 3; i++) {
    const t = await db.tuitions.findOne({ _id: ids[i] });
    await db.applications.updateOne(
      { tuitionId: t._id, studentEmail: STUDENT.email },
      { $setOnInsert: {
        tuitionId: t._id, tuitionTitle: t.title, subject: t.subject, monthlyFee: t.monthlyFee,
        tutorEmail: t.tutorEmail, studentName: STUDENT.name, studentEmail: STUDENT.email,
        studentPhone: "+880 1700-000000", preferredSchedule: "Sat / Mon / Wed, 5:00 PM",
        studentNote: "Seed application (development data).", status: i === 1 ? "accepted" : "pending", appliedAt: now,
      } },
      { upsert: true }
    );
  }
  console.log(`Seed complete: ${inserted} new tuitions, ${TUITIONS.length} total seed listings.`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
