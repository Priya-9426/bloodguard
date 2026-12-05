/**
 * Shared public URL helpers for BloodGuard.
 * Ensures all production SMS links and redirects use PUBLIC_APP_URL
 * rather than hardcoded localhost URLs.
 */

function stripTrailingSlash(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

function getPublicAppUrl() {
  const configured =
    process.env.PUBLIC_APP_URL ||
    process.env.FRONTEND_URL ||
    process.env.BACKEND_BASE_URL ||
    "http://localhost:4000";
  return stripTrailingSlash(configured);
}

function isLocalhostUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(
    String(url || "").trim(),
  );
}

function buildDonorActionLinks(acceptToken, rejectToken) {
  const baseUrl = getPublicAppUrl();
  if (process.env.NODE_ENV === "production" && isLocalhostUrl(baseUrl)) {
    console.warn(
      "[BloodGuard URL] PUBLIC_APP_URL is not configured for production; SMS links currently point to localhost.",
    );
  }
  return {
    baseUrl,
    acceptUrl: `${baseUrl}/respond/accept/${acceptToken}`,
    rejectUrl: `${baseUrl}/respond/reject/${rejectToken}`,
  };
}

module.exports = {
  getPublicAppUrl,
  isLocalhostUrl,
  buildDonorActionLinks,
};
