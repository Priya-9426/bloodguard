const crypto = require("crypto");

/**
 * Generate a cryptographically random opaque bearer token for SMS links.
 */
function generateRawToken() {
  return crypto.randomBytes(24).toString("hex");
}

/**
 * Compute deterministic SHA-256 hex digest for storing tokens safely in MongoDB.
 */
function hashToken(rawToken) {
  return crypto
    .createHash("sha256")
    .update(String(rawToken || ""))
    .digest("hex");
}

module.exports = { generateRawToken, hashToken };
