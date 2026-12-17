const express = require("express");
const Stripe = require("stripe");
const db = require("../db");
const { verifyToken } = require("../middleware");
const { errorResponse, ok } = require("../utils");

const router = express.Router();
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

const PLANS = {
  tutor: { priceEnv: "STRIPE_TUTOR_PRICE_ID", amount: 15, planName: "Pro Tutor" },
  student: { priceEnv: "STRIPE_STUDENT_PRICE_ID", amount: 10, planName: "Pro Student" },
};

function clientOrigin() {
  return (process.env.CLIENT_ORIGIN || process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim().replace(/\/+$/, "");
}

// Activate Pro after verified Stripe session. Idempotent via unique stripeSessionId.
async function activateFromSession(session) {
  const email = session.metadata?.userEmail || session.customer_details?.email || session.customer_email;
  const role = session.metadata?.userRole;
  if (!email || !["student", "tutor"].includes(role)) throw new Error("Invalid Stripe session metadata.");
  const priceId = session.line_items?.data?.[0]?.price?.id || session.metadata?.priceId;
  const expectedPrice = process.env[PLANS[role].priceEnv];
  if (expectedPrice && priceId && priceId !== expectedPrice) throw new Error("Stripe price does not match the user role plan.");
  const amountTotal = session.amount_total != null ? session.amount_total / 100 : PLANS[role].amount;
  const currency = (session.currency || "usd").toLowerCase();
  if (amountTotal !== PLANS[role].amount || currency !== "usd") throw new Error("Stripe amount/currency mismatch.");

  const existing = await db.payments.findOne({ stripeSessionId: session.id });
  if (existing) return existing;
  const user = await db.users.findOne({ email });
  if (!user || user.role !== role) throw new Error("User/role mismatch for this payment.");

  const payment = {
    userEmail: email, userName: user.name || "", userRole: role,
    planName: PLANS[role].planName, amount: amountTotal, currency,
    transactionId: session.payment_intent || session.id,
    stripeSessionId: session.id, stripeSubscriptionId: session.subscription || null, paymentStatus: "paid", paidAt: new Date(),
  };
  try {
    const r = await db.payments.insertOne(payment);
    payment._id = r.insertedId;
  } catch (e) {
    if (e.code === 11000) return db.payments.findOne({ stripeSessionId: session.id });
    throw e;
  }
  await db.updateUserEverywhere(email, { plan: "pro" });
  return payment;
}

// Webhook FIRST with raw body (mounted before express.json in server.js via router order below).
router.post("/payments/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return errorResponse(res, 503, "Stripe webhook is not configured.");
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (e) { return errorResponse(res, 400, `Webhook signature verification failed.`); }
  try {
    if (event.type === "checkout.session.completed") {
      const session = await stripe.checkout.sessions.retrieve(event.data.object.id, { expand: ["line_items.data.price"] });
      if (session.payment_status === "paid" || session.mode === "subscription") await activateFromSession(session);
    }
    res.json({ received: true });
  } catch (e) { console.error("Webhook activation error:", e.message); errorResponse(res, 500, "Webhook processing failed."); }
});

router.use(express.json({ limit: "1mb" }));

// Create checkout session (role taken from trusted DB record, never frontend)
router.post("/payments/create-checkout-session", verifyToken, async (req, res) => {
  try {
    if (!stripe) return errorResponse(res, 503, "Stripe is not configured on the server.");
    const role = req.appUser.role;
    if (!PLANS[role]) return errorResponse(res, 403, "Pro plans are available for Students and Tutors only.");
    if (req.appUser.plan === "pro") return errorResponse(res, 409, "You already have an active Pro plan.");
    const priceId = process.env[PLANS[role].priceEnv];
    if (!priceId) return errorResponse(res, 503, "Stripe price is not configured for this plan.");
    const price = await stripe.prices.retrieve(priceId);
    if (!price.active || price.unit_amount / 100 !== PLANS[role].amount || price.currency !== "usd" || price.recurring?.interval !== "month")
      return errorResponse(res, 503, "Configured Stripe price does not match the required monthly plan.");
    const origin = clientOrigin();
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      customer_email: req.appUser.email,
      success_url: `${origin}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/payment/cancelled`,
      metadata: { userEmail: req.appUser.email, userRole: role, priceId },
      subscription_data: { metadata: { userEmail: req.appUser.email, userRole: role } },
    });
    ok(res, { url: session.url, sessionId: session.id }, 201);
  } catch (e) { console.error("Checkout error:", e.message); errorResponse(res, 500, "Failed to create checkout session."); }
});

// Verify checkout session after redirect (secure fallback/complement to webhook)
router.post("/payments/verify-session", verifyToken, async (req, res) => {
  try {
    if (!stripe) return errorResponse(res, 503, "Stripe is not configured on the server.");
    const { sessionId } = req.body;
    if (!sessionId || typeof sessionId !== "string") return errorResponse(res, 400, "sessionId is required.");
    const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["line_items.data.price"] });
    if (session.metadata?.userEmail !== req.appUser.email) return errorResponse(res, 403, "Checkout session does not belong to this user.");
    if (!(session.payment_status === "paid" || session.mode === "subscription")) return errorResponse(res, 400, "Payment is not completed yet.");
    if (session.status !== "complete" && session.payment_status !== "paid") return errorResponse(res, 400, "Checkout session is not complete.");
    const payment = await activateFromSession(session);
    ok(res, { message: "Pro plan activated successfully.", payment });
  } catch (e) { console.error("Verify session error:", e.message); errorResponse(res, 400, e.message || "Payment verification failed."); }
});

module.exports = router;
