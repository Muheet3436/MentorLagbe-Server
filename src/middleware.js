const db = require("./db");
const { errorResponse } = require("./utils");

const AUTH_BASE_URL = (process.env.BETTER_AUTH_URL || "http://localhost:3000").trim().replace(/\/+$/, "").replace(/\/api\/auth$/, "");
const JWKS_URL = `${AUTH_BASE_URL}/api/auth/jwks`;
let joseModule, JWKS;

async function verifyToken(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return errorResponse(res, 401, "JWT token is required. Please login.");
    const token = authHeader.substring(7).trim();
    if (!token) return errorResponse(res, 401, "JWT token is missing.");
    if (!joseModule) {
      joseModule = await import("jose");
      JWKS = joseModule.createRemoteJWKSet(new URL(JWKS_URL));
    }
    const { payload } = await joseModule.jwtVerify(token, JWKS, {
      issuer: AUTH_BASE_URL, audience: AUTH_BASE_URL, algorithms: ["EdDSA"],
    });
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
