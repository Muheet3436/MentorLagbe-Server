# MentorLagbe — Server

Express 5 API for MentorLagbe. All business data is served from here; the Next.js
client only hosts BetterAuth (`/api/auth/[...all]`) and pages.

## Setup

```bash
npm install
cp .env.example .env   # fill values (see below)
npm start              # or npm run dev (nodemon)
```

## Environment variables

| Variable | Purpose |
|---|---|
| `PORT` | Server port (default 5000) |
| `DB_NAME` | Must be `mentorlagbe` (app fails fast otherwise) |
| `MONGODB_URI` | MongoDB Atlas connection string |
| `BETTER_AUTH_SECRET` | Must match the client BetterAuth secret |
| `BETTER_AUTH_URL` | Public client URL — JWTs are verified against its JWKS endpoint |
| `STRIPE_SECRET_KEY` | Stripe secret key (server-only) |
| `STRIPE_TUTOR_PRICE_ID` | Recurring $15/month Tutor Pro price |
| `STRIPE_STUDENT_PRICE_ID` | Recurring $10/month Student Pro price |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret (`whsec_...`) |
| `IMGBB_API_KEY` | ImgBB key (server-only; must be a valid, unblocked key) |
| `CLIENT_ORIGIN` | Allowed CORS origin (comma-separated allowed) |

## Auth model

- BetterAuth (in the client) issues JWTs via its `jwt()` plugin.
- Express verifies them against the remote JWKS (`verifyToken`), loads the
  BetterAuth user, syncs the application `users` record, and enforces roles from
  the trusted DB record: `verifyStudent`, `verifyTutor`, `verifyAdmin`.
- Frontend-sent role/plan/ownership/payment values are never trusted.

## Collections (application data)

`users`, `tuitions`, `applications`, `payments` — see
`src/db.js` for indexes. (BetterAuth internal collections `user/session/account/
verification` also exist in the same DB; they are required by the Mongo adapter.)

## API endpoints

Public: `GET /api/health`, `GET /api/public/stats`, `GET /api/tuitions`
(search/subject/classLevel/mode + pagination), `GET /api/tuitions/latest`,
`GET /api/tuitions/:id`

Auth (any role): `GET/PATCH /api/me`

Student: `POST /api/applications`, `GET /api/applications/mine`,
`DELETE /api/applications/:id`, `GET /api/student/stats`,
`POST /api/bookmarks`, `DELETE /api/bookmarks/:tuitionId`, `GET /api/bookmarks/mine`

Tutor: `POST/GET /api/tuitions`, `GET /api/tuitions/mine`, `PUT/PATCH/DELETE /api/tuitions/:id`,
`GET /api/tutor/stats`, `GET /api/applications/tutor`, `PATCH /api/applications/:id/status`

Reviews: `POST /api/tuitions/:id/reviews` (accepted students only)

Upload: `POST /api/upload/image` (multipart `image`, ≤5 MB → ImgBB URL)

Payments: `POST /api/payments/create-checkout-session`,
`POST /api/payments/verify-session`, `POST /api/payments/webhook` (raw body, signature-checked)

Admin: `GET /api/admin/stats`, `GET /api/admin/users`, `PATCH /api/admin/users/:id/role`,
`GET /api/admin/tuitions`, `POST /api/admin/tuitions/:id/approve|reject`,
`GET /api/admin/transactions`

## Scripts

- `node src/seed.js --confirm` — development-only seed data (12 approved tuitions,
  seed tutor/student profiles, sample applications). Refuses in production.
- `node src/make-admin.js user@example.com` — promote a registered user to admin.
- `node src/assign-role.js user@example.com student|tutor|admin` — safely (re)assign a role to an existing account in both the BetterAuth and app user records (also normalizes legacy docs missing phone/bio).
- `node src/audit-users.js` — read-only report of missing/invalid roles/plans across both user collections.

## Stripe

Checkout uses subscription mode with the role-specific recurring price from the
trusted DB role. Activation happens only after webhook signature verification or
server-side Checkout Session verification (`/api/payments/verify-session`):
amount/currency/price/user are validated, a `payments` record is inserted
(unique `stripeSessionId`), and the user is set to `plan: "pro"`.
