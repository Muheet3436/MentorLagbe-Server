const db = require("./db");
const { errorResponse } = require("./utils");

const AUTH_BASE_URL = (process.env.BETTER_AUTH_URL || "http://localhost:3000").trim().replace(/\/+$/, "").replace(/\/api\/auth$/, "");
// Trusted issuers: the configured auth origin plus the known production
// client origin. Tokens are only ever minted by these origins (keys fetched
// from their own /api/auth/jwks), so accepting either protects against
// BETTER_AUTH_URL drift between the two Vercel projects breaking every
// fresh login (the classic "works in my old browser session, 401 in
// incognito" failure: stale tokens minted under the matching issuer pass,
// freshly minted ones do not).
const PROD_CLIENT_ORIGIN = "https://mentor-lagbe-client-zeta.vercel.app";
const TRUSTED_ISSUERS = [...new Set([AUTH_BASE_URL, PROD_CLIENT_ORIGIN])];
let joseModule;
const jwksByIssuer = new Map();

async function verifyJwtForIssuers(token) {
  if (!joseModule) joseModule = await import("jose");
  let lastError;
  for (const issuer of TRUSTED_ISSUERS) {
    if (!jwksByIssuer.has(issuer)) {
      jwksByIssuer.set(issuer, joseModule.createRemoteJWKSet(new URL(`${issuer}/api/auth/jwks`)));
    }
    try {
      const { payload } = await joseModule.jwtVerify(token, jwksByIssuer.get(issuer), {
        issuer, audience: issuer, algorithms: ["EdDSA"],
      });
      return payload;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

async function verifyToken(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return errorResponse(res, 401, "JWT token is required. Please login.");
    const token = authHeader.substring(7).trim();
    if (!token) return errorResponse(res, 401, "JWT token is missing.");
    const payload = await verifyJwtForIssuers(token);
    const email = typeof payload.email === "string" ? payload.email : null;
    if (!email) return errorResponse(res, 401, "JWT does not contain a valid user email.");

    const baUser = await db.baUsers.findOne({ email });
    if (!baUser) return errorResponse(res, 401, "User account not found. Please login again.");
    const appUser = await db.syncAppUser(baUser);

    if (appUser.isDisabled === true) {
      return errorResponse(res, 403, "This account has been disabled. Contact the administrator.");
    }
    req.user = { id: appUser._id, email, name: appUser.name || payload.name || "" };
    req.appUser = appUser;
    req.dbUser = appUser;
    next();
  } catch (error) {
    console.error("JWT verification failed:", error.message);
    return errorResponse(res, 401, "Invalid or expired JWT token. Please login again.");
  }
}

const requireRole = (role) => (req, res, next) => {
  if (!req.appUser || req.appUser.role !== role) return errorResponse(res, 403, `Access denied. ${role} role required.`);
  next();
};

const verifyStudent = [verifyToken, requireRole("student")];
const verifyTutor = [verifyToken, requireRole("tutor")];
const verifyAdmin = [verifyToken, requireRole("admin")];

module.exports = { verifyToken, verifyJWT: verifyToken, verifyStudent, verifyTutor, verifyAdmin, requireRole };
