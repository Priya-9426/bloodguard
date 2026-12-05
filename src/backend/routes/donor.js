const express = require("express");
const router = express.Router();
const EmergencyRequest = require("../models/EmergencyRequest");
const User = require("../models/User");
const DonorToken = require("../models/DonorToken");
const {
  notifyPatientOfAcceptance,
  notifyOtherDonorsAccepted,
} = require("../services/broadcast");
const { normalizeIndianPhone } = require("../utils/phone");
const { authenticateToken } = require("../middleware/auth");
const { getCompatibleDonorGroups } = require("../utils/compatibility");
const { hashToken } = require("../utils/tokenHash");
const { getPublicAppUrl } = require("../utils/url");
const {
  recordDonorAcceptance,
  recordDonorDecline,
} = require("../utils/receivedRequests");

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Helper to detect web crawler bot previews to avoid accidental trigger on SMS preview
function isBotCrawler(req) {
  const userAgent = req.headers["user-agent"] || "";
  const isBot =
    /bot|crawler|spider|facebookexternalhit|whatsapp|telegrambot|slackbot|skypeuripreview|preview/i.test(
      userAgent,
    );
  const isPrefetch =
    req.headers["purpose"] === "prefetch" ||
    req.headers["x-purpose"] === "preview" ||
    req.headers["sec-purpose"] === "prefetch";
  return isBot || isPrefetch;
}

async function findTokenRecord(rawToken, expectedAction = null) {
  const tokenHash = hashToken(rawToken);
  const query = {
    $or: [{ tokenHash }, { token: rawToken }],
  };
  if (expectedAction) {
    query.action = expectedAction;
  }
  return DonorToken.findOne(query);
}

function buildRequestSummary(request, donor) {
  return {
    requestNumber: request.requestNumber || String(request._id),
    bloodGroup: request.bloodGroup,
    unitsRequired: request.unitsRequired,
    hospitalName: request.hospitalName,
    city: request.city || "Salem",
    urgency: request.urgency || "CRITICAL",
    status: request.status,
    patientName: request.patientName,
    contactPhone: request.contactPhone,
    donorName: donor?.name || "Donor",
    donorPublicId: donor?.donorId || null,
    acceptedByDonorName: request.acceptedByDonorName || null,
  };
}

/**
 * Read-only validation of a donor response token (never mutates DB).
 */
async function validateTokenState(rawToken, expectedAction = null) {
  const donorToken = await findTokenRecord(rawToken, expectedAction);
  if (!donorToken) {
    return {
      ok: false,
      httpStatus: 404,
      code: "invalid_token",
      title: "Link Invalid or Expired",
      message: "This response link is invalid or has expired.",
    };
  }

  const [request, donor] = await Promise.all([
    EmergencyRequest.findById(donorToken.requestId),
    User.findById(donorToken.donorId),
  ]);

  if (!request || !donor) {
    return {
      ok: false,
      httpStatus: 404,
      code: "not_found",
      title: "Request or Donor Not Found",
      message: "The associated emergency request or donor account could not be found.",
    };
  }

  const summary = buildRequestSummary(request, donor);

  // Idempotent read if already handled by this donor
  if (donorToken.used) {
    if (
      donorToken.action === "accept" &&
      request.acceptedByDonorId &&
      request.acceptedByDonorId.toString() === donor._id.toString()
    ) {
      return {
        ok: false,
        httpStatus: 200,
        code: "already_accepted_by_you",
        action: donorToken.action,
        title: "Acceptance Already Confirmed",
        message: "You have already accepted this emergency request.",
        donorToken,
        request,
        donor,
        summary,
      };
    }

    if (
      donorToken.action === "reject" &&
      (request.declinedDonorIds || []).some(
        (id) => id.toString() === donor._id.toString(),
      )
    ) {
      return {
        ok: false,
        httpStatus: 200,
        code: "already_declined",
        action: donorToken.action,
        title: "Response Already Recorded",
        message:
          "Your decline response was already recorded. The request remains open for other eligible donors.",
        donorToken,
        request,
        donor,
        summary,
      };
    }

    return {
      ok: false,
      httpStatus: 410,
      code: "token_used",
      action: donorToken.action,
      title: "Link Already Used",
      message: "This one-time response link has already been used.",
      donorToken,
      request,
      donor,
      summary,
    };
  }

  if (donorToken.expiresAt && donorToken.expiresAt <= new Date()) {
    return {
      ok: false,
      httpStatus: 410,
      code: "token_expired",
      action: donorToken.action,
      title: "Link Expired",
      message: "This response link has expired for security reasons.",
      donorToken,
      request,
      donor,
      summary,
    };
  }

  const isDonorRole = Array.isArray(donor.roles)
    ? donor.roles.includes("donor")
    : donor.role === "donor";
  const compatibleGroups = getCompatibleDonorGroups(request.bloodGroup);

  if (!isDonorRole || !compatibleGroups.includes(donor.bloodGroup)) {
    return {
      ok: false,
      httpStatus: 403,
      code: "donor_ineligible_group",
      action: donorToken.action,
      title: "Donor Not Eligible",
      message: "This response link is not valid for this donor profile.",
      donorToken,
      request,
      donor,
      summary,
    };
  }

  if (donorToken.action === "accept" && !donor.isEligibleToDonate()) {
    return {
      ok: false,
      httpStatus: 409,
      code: "donor_56_day_ineligible",
      action: donorToken.action,
      title: "Donation Eligibility Notice",
      message:
        "You do not currently meet the 56-day whole blood interval or availability requirements.",
      donorToken,
      request,
      donor,
      summary,
    };
  }

  if (request.status !== "broadcasting") {
    return {
      ok: false,
      httpStatus: 409,
      code: "request_unavailable",
      action: donorToken.action,
      title:
        request.status === "accepted" || request.status === "fulfilled"
          ? "Request Already Fulfilled or Accepted"
          : "Request Closed",
      message:
        request.status === "accepted" || request.status === "fulfilled"
          ? `This emergency request is no longer available. It was already accepted by ${request.acceptedByDonorName || "another donor"}.`
          : `This emergency request is no longer accepting responses (status: ${request.status}).`,
      donorToken,
      request,
      donor,
      summary,
    };
  }

  return {
    ok: true,
    httpStatus: 200,
    code: "ready",
    action: donorToken.action,
    donorToken,
    request,
    donor,
    summary,
  };
}

/**
 * Atomically execute confirmed ACCEPT action.
 */
async function executeTokenAccept(rawToken) {
  const check = await validateTokenState(rawToken, "accept");
  if (!check.ok) {
    return {
      success: check.code === "already_accepted_by_you",
      ...check,
    };
  }

  const { donorToken, request, donor } = check;

  // Atomically claim token to prevent replay / concurrent double-click
  const claimedToken = await DonorToken.findOneAndUpdate(
    {
      _id: donorToken._id,
      used: false,
      expiresAt: { $gt: new Date() },
    },
    { $set: { used: true, usedAt: new Date() } },
    { new: true },
  );

  if (!claimedToken) {
    const latestReq = await EmergencyRequest.findById(request._id);
    if (
      latestReq &&
      latestReq.acceptedByDonorId &&
      latestReq.acceptedByDonorId.toString() === donor._id.toString()
    ) {
      return {
        success: true,
        httpStatus: 200,
        code: "already_accepted_by_you",
        action: "accept",
        title: "Acceptance Already Confirmed",
        message: "You have already accepted this emergency request.",
        summary: buildRequestSummary(latestReq, donor),
      };
    }
    return {
      success: false,
      httpStatus: 409,
      code: "token_used",
      action: "accept",
      title: "Link Already Used",
      message: "This response link has already been used.",
      summary: buildRequestSummary(latestReq || request, donor),
    };
  }

  // Atomically lock request (first-acceptance wins)
  const updated = await EmergencyRequest.findOneAndUpdate(
    {
      _id: request._id,
      status: "broadcasting",
      declinedDonorIds: { $ne: donor._id },
      releasedDonorIds: { $ne: donor._id },
    },
    {
      status: "accepted",
      acceptedByDonorId: donor._id,
      acceptedByDonorName: donor.name,
      acceptedByDonorPhone: normalizeIndianPhone(donor.phone),
      acceptedByDonorPublicId:
        donor.donorId || `DN${String(donor.phone).slice(-5)}`,
      acceptedAt: new Date(),
      $push: {
        acceptanceHistory: {
          donorId: donor._id,
          donorName: donor.name,
          donorPhone: donor.phone,
          donorPublicId: donor.donorId || `DN${String(donor.phone).slice(-5)}`,
          acceptedAt: new Date(),
        },
        auditTrail: {
          action: "donor_accepted_via_sms",
          performedBy: donor._id,
          performedByRole: "donor",
          timestamp: new Date(),
          details: { via: "sms_token_accept_confirmed" },
        },
      },
    },
    { new: true },
  );

  // Mark all remaining tokens for this donor + request as used
  await DonorToken.updateMany(
    { requestId: request._id, donorId: donor._id },
    { $set: { used: true, usedAt: new Date() } },
  );

  if (!updated) {
    const existing = await EmergencyRequest.findById(request._id).lean();
    return {
      success: false,
      httpStatus: 409,
      code: "request_already_accepted",
      action: "accept",
      title: "Request Already Accepted",
      message: `Another donor (${existing?.acceptedByDonorName || "verified donor"}) accepted this request just moments ahead.`,
      summary: buildRequestSummary(existing || request, donor),
    };
  }

  await User.findByIdAndUpdate(donor._id, { $inc: { totalDonations: 1 } });
  await recordDonorAcceptance(donor._id, updated._id);

  notifyPatientOfAcceptance({
    request: updated,
    donor: donor.toJSON ? donor.toJSON() : donor,
  }).catch((err) => console.error("[SMS Patient Notify Error]", err.message));

  notifyOtherDonorsAccepted({
    request: updated,
    winningDonorId: donor._id,
  }).catch((err) => console.error("[SMS Other Donors Error]", err.message));

  return {
    success: true,
    httpStatus: 200,
    code: "accepted",
    action: "accept",
    title: "Acceptance Confirmed — Thank You!",
    message: `You have successfully accepted emergency request ${updated.requestNumber || updated._id}.`,
    summary: buildRequestSummary(updated, donor),
  };
}

/**
 * Atomically execute confirmed REJECT action.
 * Keeps request open for all other eligible donors.
 */
async function executeTokenReject(rawToken) {
  const check = await validateTokenState(rawToken, "reject");
  if (!check.ok) {
    return {
      success: check.code === "already_declined",
      ...check,
    };
  }

  const { donorToken, request, donor } = check;

  const claimedToken = await DonorToken.findOneAndUpdate(
    {
      _id: donorToken._id,
      used: false,
      expiresAt: { $gt: new Date() },
    },
    { $set: { used: true, usedAt: new Date() } },
    { new: true },
  );

  if (!claimedToken) {
    return {
      success: true,
      httpStatus: 200,
      code: "already_declined",
      action: "reject",
      title: "Response Already Recorded",
      message:
        "Your response has already been recorded. The request remains open for other eligible donors.",
      summary: buildRequestSummary(request, donor),
    };
  }

  await EmergencyRequest.findOneAndUpdate(
    { _id: request._id, status: "broadcasting" },
    {
      $addToSet: { declinedDonorIds: donor._id },
      $push: {
        auditTrail: {
          action: "donor_declined_via_sms",
          performedBy: donor._id,
          performedByRole: "donor",
          timestamp: new Date(),
          details: { via: "sms_token_reject_confirmed" },
        },
      },
    },
  );

  await DonorToken.updateMany(
    { requestId: request._id, donorId: donor._id },
    { $set: { used: true, usedAt: new Date() } },
  );

  await recordDonorDecline(donor._id, request._id);

  return {
    success: true,
    httpStatus: 200,
    code: "declined",
    action: "reject",
    title: "Response Recorded",
    message:
      "Your decline response has been recorded. The emergency request remains open for other eligible donors.",
    summary: buildRequestSummary(request, donor),
  };
}

// ── JSON Endpoints for React Confirmation Screen (/respond/:action/:token) ──
router.get("/token-info/:token", async (req, res) => {
  const expectedAction =
    req.query.action === "accept" || req.query.action === "reject"
      ? req.query.action
      : null;
  const result = await validateTokenState(req.params.token, expectedAction);

  return res.status(result.httpStatus).json({
    valid: result.ok,
    code: result.code,
    action: result.action || expectedAction,
    title: result.title || "Confirm Emergency Response",
    message:
      result.message ||
      "Please review the request details below and confirm your response.",
    requestSummary: result.summary || null,
  });
});

router.post("/token-confirm/:token", async (req, res) => {
  const expectedAction =
    req.body?.action === "accept" || req.body?.action === "reject"
      ? req.body.action
      : null;

  const tokenDoc = await findTokenRecord(req.params.token, expectedAction);
  if (!tokenDoc) {
    return res.status(404).json({
      success: false,
      code: "invalid_token",
      title: "Link Invalid or Expired",
      message: "This response link is invalid or has expired.",
    });
  }

  const result =
    tokenDoc.action === "accept"
      ? await executeTokenAccept(req.params.token)
      : await executeTokenReject(req.params.token);

  return res.status(result.httpStatus).json({
    success: result.success,
    code: result.code,
    action: result.action,
    title: result.title,
    message: result.message,
    requestSummary: result.summary || null,
  });
});

// ── Direct Backend HTML Routes (Confirmation Screen on GET, Mutation on POST) ──
router.get("/token-accept/:token", async (req, res) => {
  if (isBotCrawler(req)) {
    return res.status(200).send(
      buildPage({
        title: "BloodGuard Emergency Response",
        icon: "🩸",
        body: "<p>Open this link in your browser to review and confirm your acceptance.</p>",
        color: "#dc2626",
      }),
    );
  }

  const check = await validateTokenState(req.params.token, "accept");
  if (!check.ok) {
    return res.status(check.httpStatus).send(
      buildPage({
        title: check.title,
        icon: check.code === "already_accepted_by_you" ? "✅" : "⚠️",
        body: `<p>${escapeHtml(check.message)}</p>`,
        color: check.code === "already_accepted_by_you" ? "#059669" : "#dc2626",
      }),
    );
  }

  const s = check.summary;
  return res.status(200).send(
    buildPage({
      title: "Confirm Blood Donation Acceptance",
      icon: "🩸",
      color: "#059669",
      body: `
        <p>Hello <strong>${escapeHtml(s.donorName)}</strong>, please confirm that you are available to donate for this emergency request:</p>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:16px;margin:16px 0;text-align:left;font-size:13px;line-height:1.7;">
          <p><strong>Request ID:</strong> ${escapeHtml(s.requestNumber)}</p>
          <p><strong>Blood Group:</strong> ${escapeHtml(s.bloodGroup)} (${s.unitsRequired} unit${s.unitsRequired > 1 ? "s" : ""})</p>
          <p><strong>Hospital:</strong> ${escapeHtml(s.hospitalName)}, ${escapeHtml(s.city)}</p>
          <p><strong>Urgency:</strong> ${escapeHtml(s.urgency)}</p>
        </div>
        <form method="POST" action="/api/donors/token-accept/${encodeURIComponent(req.params.token)}">
          <button type="submit" style="width:100%;padding:13px 18px;border:none;border-radius:12px;background:#059669;color:#fff;font-size:15px;font-weight:700;cursor:pointer;">
            Confirm Acceptance
          </button>
        </form>
      `,
    }),
  );
});

router.post("/token-accept/:token", async (req, res) => {
  const result = await executeTokenAccept(req.params.token);
  const s = result.summary;
  const appUrl = getPublicAppUrl();

  if (!result.success) {
    return res.status(result.httpStatus).send(
      buildPage({
        title: result.title,
        icon: "⚠️",
        color: "#dc2626",
        body: `<p>${escapeHtml(result.message)}</p><p style="margin-top:14px;"><a href="${escapeHtml(appUrl)}" style="color:#dc2626;font-weight:700;">Open BloodGuard Website</a></p>`,
      }),
    );
  }

  return res.status(200).send(
    buildPage({
      title: `🩸 ${result.title}`,
      icon: "❤️",
      color: "#059669",
      body: `
        <p>${escapeHtml(result.message)}</p>
        <div style="background:#f0fdf4;border:1px solid #86efac;border-radius:14px;padding:16px;margin:16px 0;text-align:left;font-size:13px;line-height:1.7;">
          <p><strong>Request Number:</strong> ${escapeHtml(s.requestNumber)}</p>
          <p><strong>Blood Group Needed:</strong> ${escapeHtml(s.bloodGroup)} (${s.unitsRequired} unit${s.unitsRequired > 1 ? "s" : ""})</p>
          <p><strong>Hospital:</strong> ${escapeHtml(s.hospitalName)}, ${escapeHtml(s.city)}</p>
          <p><strong>Urgency:</strong> ${escapeHtml(s.urgency)}</p>
          <p><strong>Patient Contact:</strong> ${escapeHtml(s.contactPhone)}</p>
        </div>
        <p>The patient and medical team have been notified with your contact details.</p>
        <p style="margin-top:14px;"><a href="${escapeHtml(appUrl)}" style="color:#059669;font-weight:700;">Return to BloodGuard Website</a></p>
      `,
    }),
  );
});

router.get("/token-reject/:token", async (req, res) => {
  if (isBotCrawler(req)) {
    return res.status(200).send(
      buildPage({
        title: "BloodGuard Emergency Response",
        icon: "🩸",
        body: "<p>Open this link in your browser to review and confirm your response.</p>",
        color: "#64748b",
      }),
    );
  }

  const check = await validateTokenState(req.params.token, "reject");
  if (!check.ok) {
    return res.status(check.httpStatus).send(
      buildPage({
        title: check.title,
        icon: check.code === "already_declined" ? "🙏" : "⚠️",
        body: `<p>${escapeHtml(check.message)}</p>`,
        color: check.code === "already_declined" ? "#64748b" : "#dc2626",
      }),
    );
  }

  const s = check.summary;
  return res.status(200).send(
    buildPage({
      title: "Confirm Unable to Donate",
      icon: "🙏",
      color: "#475569",
      body: `
        <p>Hello <strong>${escapeHtml(s.donorName)}</strong>, confirm if you cannot donate for this request. The request will stay open for other eligible donors.</p>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:16px;margin:16px 0;text-align:left;font-size:13px;line-height:1.7;">
          <p><strong>Request ID:</strong> ${escapeHtml(s.requestNumber)}</p>
          <p><strong>Blood Group:</strong> ${escapeHtml(s.bloodGroup)} (${s.unitsRequired} unit${s.unitsRequired > 1 ? "s" : ""})</p>
          <p><strong>Hospital:</strong> ${escapeHtml(s.hospitalName)}, ${escapeHtml(s.city)}</p>
          <p><strong>Urgency:</strong> ${escapeHtml(s.urgency)}</p>
        </div>
        <form method="POST" action="/api/donors/token-reject/${encodeURIComponent(req.params.token)}">
          <button type="submit" style="width:100%;padding:13px 18px;border:none;border-radius:12px;background:#475569;color:#fff;font-size:15px;font-weight:700;cursor:pointer;">
            Confirm Unable to Donate
          </button>
        </form>
      `,
    }),
  );
});

router.post("/token-reject/:token", async (req, res) => {
  const result = await executeTokenReject(req.params.token);
  const appUrl = getPublicAppUrl();

  return res.status(result.httpStatus).send(
    buildPage({
      title: result.title,
      icon: result.success ? "🙏" : "⚠️",
      color: result.success ? "#64748b" : "#dc2626",
      body: `
        <p>${escapeHtml(result.message)}</p>
        <p style="margin-top:14px;"><a href="${escapeHtml(appUrl)}" style="color:#dc2626;font-weight:700;">Return to BloodGuard Website</a></p>
      `,
    }),
  );
});

// ── GET /api/donors/search ────────────────────────────────────
// Section 5: Donor Search for Patients and Administrators
router.get("/search", authenticateToken, async (req, res) => {
  const {
    bloodGroup,
    compatible = "true",
    state,
    district,
    city,
    availability = "true",
    eligibleOnly = "true",
  } = req.query;

  const filter = {
    roles: "donor",
  };

  if (state && state.trim()) {
    filter.state = new RegExp(`^${state.trim()}$`, "i");
  }

  if (district && district.trim()) {
    filter.district = new RegExp(`^${district.trim()}$`, "i");
  }

  if (city && city.trim()) {
    filter.city = new RegExp(`^${city.trim()}$`, "i");
  }

  if (availability === "true") {
    filter.isAvailable = true;
  }

  if (bloodGroup && bloodGroup.trim()) {
    const bg = bloodGroup.trim();
    if (compatible === "true") {
      const allowedGroups = getCompatibleDonorGroups(bg);
      filter.bloodGroup = { $in: allowedGroups };
    } else {
      filter.bloodGroup = bg;
    }
  }

  // 56-day refractory rule
  if (eligibleOnly === "true") {
    const fiftySixDaysAgo = new Date(Date.now() - 56 * 24 * 60 * 60 * 1000);
    filter.$or = [
      { lastDonationDate: null },
      { lastDonationDate: { $exists: false } },
      { lastDonationDate: { $lte: fiftySixDaysAgo } },
    ];
  }

  const isAdmin = req.user.roles && req.user.roles.includes("admin");

  let selectFields =
    "donorId bloodGroup state district city isAvailable totalDonations hospitalAffiliation createdAt";
  if (isAdmin) {
    selectFields += " name email phone lastDonationDate";
  }

  const donors = await User.find(filter)
    .select(selectFields)
    .sort({ totalDonations: -1, createdAt: -1 })
    .limit(100)
    .lean();

  const formattedDonors = donors.map((d) => {
    const today = new Date();
    const daysSince = d.lastDonationDate
      ? Math.floor(
          (today - new Date(d.lastDonationDate)) / (1000 * 60 * 60 * 24),
        )
      : 999;
    const isEligible = d.isAvailable !== false && daysSince >= 56;

    return {
      id: d._id,
      donorId: d.donorId || `DN${String(d.phone || d._id).slice(-5)}`,
      name: isAdmin ? d.name : `Donor ${d.donorId || ""}`,
      email: isAdmin ? d.email : undefined,
      phone: isAdmin ? d.phone : undefined,
      bloodGroup: d.bloodGroup,
      state: d.state || "Tamil Nadu",
      district: d.district || "Salem",
      city: d.city || "Salem",
      isAvailable: d.isAvailable,
      isEligible,
      daysSinceLastDonation: daysSince === 999 ? null : daysSince,
      totalDonations: d.totalDonations || 0,
      hospitalAffiliation: d.hospitalAffiliation || null,
    };
  });

  return res.json({ donors: formattedDonors, count: formattedDonors.length });
});

// ── Helper: Build clean responsive HTML response page ─────────
function buildPage({ title, icon, body, color }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)} — BloodGuard</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
    .card{background:#fff;border-radius:24px;padding:36px;max-width:500px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,.08);text-align:center;border:1px solid #e2e8f0}
    .icon{font-size:56px;margin-bottom:14px}
    h1{font-size:20px;font-weight:800;color:#0f172a;margin-bottom:14px;line-height:1.3}
    .body{font-size:14px;color:#475569;line-height:1.6;text-align:left}
    .body p{margin-bottom:10px}
    .brand{margin-top:24px;padding-top:16px;border-top:1px solid #e2e8f0;font-size:12px;color:#94a3b8}
    .brand strong{color:#dc2626}
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${icon}</div>
    <h1 style="color:${color}">${escapeHtml(title)}</h1>
    <div class="body">${body}</div>
    <div class="brand"><strong>🩸 BloodGuard</strong> • Emergency Blood Coordination Platform</div>
  </div>
</body>
</html>`;
}

module.exports = router;
