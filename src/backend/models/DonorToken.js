const mongoose = require("mongoose");

/**
 * DonorToken — Secure one-time-use tokens for SMS accept/reject links.
 * Each eligible donor gets a unique token per request & action.
 * Only the SHA-256 hash (`tokenHash`) is stored for newly issued tokens;
 * `token` remains sparse/optional only for backward compatibility.
 * Donor must confirm on the confirmation screen (no DB mutation on GET).
 */
const DonorTokenSchema = new mongoose.Schema(
  {
    tokenHash: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },
    token: {
      type: String,
      sparse: true,
      index: true,
    },
    requestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "EmergencyRequest",
      required: true,
    },
    donorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // Whether this specific token is for accepting or rejecting
    action: {
      type: String,
      enum: ["accept", "reject"],
      required: true,
    },
    // Has this token been used already?
    used: {
      type: Boolean,
      default: false,
    },
    usedAt: {
      type: Date,
      default: null,
    },
    // Token auto-expires after 24 hours
    expiresAt: {
      type: Date,
      required: true,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
  },
  {
    timestamps: true,
  },
);

// ── TTL index — MongoDB auto-deletes expired tokens ──────────
DonorTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
DonorTokenSchema.index({ requestId: 1, donorId: 1, action: 1 });

module.exports = mongoose.model("DonorToken", DonorTokenSchema);
