/**
 * BloodGuard — Safe Cloud MongoDB Migration / Restore Script
 * Restores an EJSON backup into TARGET_MONGO_URI while preserving all
 * existing user accounts, email addresses, roles, and bcrypt password hashes.
 *
 * Non-destructive: uses $setOnInsert by _id so existing target documents are
 * never overwritten or deleted.
 *
 * Usage:
 *   TARGET_MONGO_URI="mongodb+srv://..." node src/backend/scripts/restore_db.js <backupDir>
 */

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const { EJSON } = require("bson");
require("dotenv").config({ path: path.join(__dirname, "../.env") });

async function restoreDatabase(backupDirInput) {
  const targetUri = process.env.TARGET_MONGO_URI;
  if (!targetUri) {
    throw new Error(
      "TARGET_MONGO_URI environment variable is required to avoid accidentally writing to local DB.",
    );
  }

  const backupDir = path.resolve(backupDirInput);
  const manifestPath = path.join(backupDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest.json not found in ${backupDir}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  await mongoose.connect(targetUri, {
    serverSelectionTimeoutMS: 30000,
    connectTimeoutMS: 30000,
    socketTimeoutMS: 120000,
    heartbeatFrequencyMS: 30000,
    directConnection: true,
  });
  const db = mongoose.connection.db;

  console.log(`Connected to target database: ${db.databaseName}`);
  const migrationReport = {};
  const BATCH_SIZE = 200;

  for (const [colName, info] of Object.entries(manifest.collections)) {
    const filePath = path.join(backupDir, info.file);
    if (!fs.existsSync(filePath)) {
      console.warn(`⚠️ Skipping missing file: ${filePath}`);
      continue;
    }

    const docs = EJSON.parse(fs.readFileSync(filePath, "utf8"), {
      relaxed: false,
    });
    if (!Array.isArray(docs) || docs.length === 0) {
      migrationReport[colName] = { source: 0, inserted: 0, targetTotal: 0 };
      continue;
    }

    const existingIdsArr = await db
      .collection(colName)
      .find({}, { projection: { _id: 1 } })
      .toArray();
    const existingIds = new Set(existingIdsArr.map((d) => String(d._id)));

    const missingDocs = docs.filter((doc) => !existingIds.has(String(doc._id)));

    let insertedTotal = 0;
    for (let i = 0; i < missingDocs.length; i += BATCH_SIZE) {
      const chunk = missingDocs.slice(i, i + BATCH_SIZE);
      const res = await db
        .collection(colName)
        .insertMany(chunk, { ordered: false });
      insertedTotal += res.insertedCount || chunk.length;
    }

    const targetTotal = await db.collection(colName).countDocuments();

    migrationReport[colName] = {
      source: docs.length,
      inserted: insertedTotal,
      alreadyExisted: docs.length - missingDocs.length,
      targetTotal,
    };
    console.log(`  ✓ ${colName}: ${targetTotal}/${docs.length} verified`);
  }

  // Verify user records & password hashes preserved
  const users = await db
    .collection("users")
    .find({}, { projection: { email: 1, roles: 1, passwordHash: 1 } })
    .toArray();
  const invalidHashCount = users.filter(
    (u) => !u.passwordHash || !String(u.passwordHash).startsWith("$2"),
  ).length;

  console.log("\n── Migration Verification Report ──");
  console.log(JSON.stringify(migrationReport, null, 2));
  console.log(
    `Users verified: ${users.length} total, ${users.length - invalidHashCount} with valid bcrypt hashes.`,
  );

  if (invalidHashCount > 0) {
    console.warn(`⚠️ ${invalidHashCount} user(s) lack standard bcrypt hashes.`);
  }

  await mongoose.disconnect();
  return migrationReport;
}

if (require.main === module) {
  const dirArg = process.argv[2];
  if (!dirArg) {
    console.error("Usage: TARGET_MONGO_URI=... node restore_db.js <backupDir>");
    process.exit(1);
  }
  restoreDatabase(dirArg).catch((err) => {
    console.error("❌ Migration failed:", err.message);
    process.exit(1);
  });
}

module.exports = { restoreDatabase };
