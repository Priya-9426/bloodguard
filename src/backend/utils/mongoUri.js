/**
 * Safely resolve and sanitize MongoDB connection strings.
 * Handles unescaped special characters (e.g. '@') in credentials and supports
 * discrete Railway env vars (MONGO_HOST, MONGO_USER, MONGO_PASS, MONGO_DB).
 */
function resolveMongoUri() {
  if (process.env.MONGO_HOST && process.env.MONGO_USER && process.env.MONGO_PASS) {
    const user = encodeURIComponent(process.env.MONGO_USER);
    const pass = encodeURIComponent(process.env.MONGO_PASS);
    const host = process.env.MONGO_HOST.trim();
    const port = (process.env.MONGO_PORT || "27017").trim();
    const db = (process.env.MONGO_DB || "bloodguard").trim();
    return `mongodb://${user}:${pass}@${host}:${port}/${db}?authSource=admin`;
  }

  const raw = (process.env.MONGO_URI || "mongodb://localhost:27017/bloodguard").trim();
  if (!raw.startsWith("mongodb://")) {
    return raw;
  }

  const rest = raw.slice("mongodb://".length);
  const slashIdx = rest.indexOf("/");
  const authority = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
  const tail = slashIdx === -1 ? "" : rest.slice(slashIdx);

  const lastAt = authority.lastIndexOf("@");
  if (lastAt === -1) {
    return raw;
  }

  const userinfo = authority.slice(0, lastAt);
  const hostPort = authority.slice(lastAt + 1);
  const firstColon = userinfo.indexOf(":");
  if (firstColon === -1) {
    return raw;
  }

  const rawUser = userinfo.slice(0, firstColon);
  const rawPass = userinfo.slice(firstColon + 1);

  const safeEncode = (val) => {
    try {
      const decoded = decodeURIComponent(val);
      return encodeURIComponent(decoded);
    } catch {
      return encodeURIComponent(val);
    }
  };

  return `mongodb://${safeEncode(rawUser)}:${safeEncode(rawPass)}@${hostPort}${tail}`;
}

function maskMongoUri(uri) {
  return String(uri || "").replace(/\/\/([^:]+):([^@]+)@/, "//$1:***@");
}

module.exports = { resolveMongoUri, maskMongoUri };
