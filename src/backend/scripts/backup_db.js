/**
 * BloodGuard — Non-Destructive MongoDB Backup Script
 * Exports all collections using Extended JSON (EJSON) to preserve ObjectIds,
 * Dates, and bcrypt password hashes without altering the source database.
 *
 * Usage:
 *   node src/backend/scripts/backup_db.js
 *   MONGO_URI="..." node src/backend/scripts/backup_db.js
 */

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const { EJSON } = require("bson");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

async function backupDatabase() {
  const mongoUri =
    process.env.MONGO_URI || "mongodb://localhost:27017/bloodguard";

  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 10000 });
  const db = mongoose.connection.db;
  const dbName = db.databaseName;

  const timestamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .slice(0, 19);
  const backupDir = path.resolve(__dirname, "../../../backups", `bloodguard_${timestamp}`);
  fs.mkdirSync(backupDir, { recursive: true });

  const collections = await db.listCollections().toArray();
  const manifest = {
    createdAt: new Date().toISOString(),
    databaseName: dbName,
    collections: {},
    verified: true,
  };

  for (const colInfo of collections) {
    const colName = colInfo.name;
    const docs = await db.collection(colName).find({}).toArray();
    const outFile = path.join(backupDir, `${colName}.ejson`);
    const serialized = EJSON.stringify(docs, null, 2, { relaxed: false });
    fs.writeFileSync(outFile, serialized, "utf8");

    // Read-back verification
    const parsed = EJSON.parse(fs.readFileSync(outFile, "utf8"), { relaxed: false });
    if (!Array.isArray(parsed) || parsed.length !== docs.length) {
      throw new Error(`Backup verification failed for collection ${colName}`);
    }

    manifest.collections[colName] = {
      sourceCount: docs.length,
      verifiedBackupCount: parsed.length,
      file: `${colName}.ejson`,
    };
  }

  fs.writeFileSync(
    path.join(backupDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );

  console.log(`✅ Verified backup created at: ${backupDir}`);
  console.log(`   Database: ${dbName}`);
  Object.entries(manifest.collections).forEach(([name, info]) => {
    console.log(`   - ${name}: ${info.verifiedBackupCount} documents`);
  });

  await mongoose.disconnect();
  return backupDir;
}

if (require.main === module) {
  backupDatabase().catch((err) => {
    console.error("❌ Backup failed:", err.message);
    process.exit(1);
  });
}

module.exports = { backupDatabase };
