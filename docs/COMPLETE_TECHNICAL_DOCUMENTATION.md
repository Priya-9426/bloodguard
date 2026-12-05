# BloodGuard — Complete Technical Documentation, Production Deployment & HR Review Guide

## 1. Complete Project Architecture

BloodGuard ("Smart Blood Donor Finder with Fraud Detection and Automated Emergency Alerts") is a full-stack emergency blood coordination platform built to eliminate manual sequential calling, detect anomalous/fraudulent emergency requests using Isolation Forest, enforce clinical 56-day donation eligibility, and dispatch simultaneous Fast2SMS alerts with secure, expiring Accept/Reject links.

```text
Patient / Donor / Admin (Browser / Mobile)
        │
        ▼ (HTTPS + JWT Bearer Token)
React 18 + TypeScript + Vite + Tailwind CSS Frontend (`src/`)
        │
        ▼ (REST API `/api/*`, Multipart Prescription Upload)
Node.js + Express Backend (`src/backend/server.js`)
        ├──► MongoDB (`users`, `emergencyrequests`, `donortokens`,
        │             `donorreceivedrequests`, `hospitals`, `smslogs`, `donor_history_uci`)
        ├──► Python FastAPI Isolation Forest ML Engine (`src/backend/ml/fraud_detector.py`)
        │        └─ Score >= 0.55 ─► `suspicious_review` ─► Admin Fraud Review Queue
        │        └─ Score <  0.55 ─► Proceed to Eligibility Filtering
        ├──► Deterministic Eligibility Filter (`src/backend/services/broadcast.js`)
        │        ├─ ABO/Rh Compatibility (`src/backend/utils/compatibility.js`)
        │        ├─ Availability Toggle (`isAvailable === true`)
        │        └─ 56-Day Whole Blood Interval (`lastDonationDate >= 56 days ago`)
        └──► Fast2SMS Gateway (`src/backend/services/sms.js`) + Optional FCM (`firebase.js`)
                 │
                 ▼ (Unique Donor-Specific Links using `PUBLIC_APP_URL`)
        Donor Opens `/respond/accept/:token` or `/respond/reject/:token`
                 │
                 ▼ (Confirmation Screen — No DB Mutation on GET)
        Donor Clicks Confirm ─► POST `/api/donors/token-confirm/:token`
                 │
                 ├─► Accept: Atomic `findOneAndUpdate` (`broadcasting` ─► `accepted`),
                 │           First-acceptance lock, Patient + Admin + Other Donor SMS
                 └─► Reject: Records donor in `declinedDonorIds`; request stays `broadcasting`
                             │
                             ▼ (10s Live Polling + Focus/Visibility Sync)
                 Patient / Donor / Admin Dashboards Reflect Live MongoDB State
```

---

## 2. Frontend Technologies (Verified Implementation)

| Technology | Version | Role & Implementation |
|---|---|---|
| **React** | `18.3.1` | Component UI (`src/App.tsx`, `src/pages/*`, `src/components/*`). |
| **TypeScript** | `~5.6.3` | Static typing for users, requests, hospitals, and API responses (`src/types/index.ts`, `src/utils/api.ts`). |
| **Vite** | `^6.0.5` | Dev server with `/api` proxy (`vite.config.ts`) and production bundler outputting to `dist/`. |
| **Tailwind CSS** | `^3.4.17` | Utility-first responsive styling across desktop and mobile (`tailwind.config.js`). |
| **State & Routing** | React Context | `src/context/BloodGuardContext.tsx` manages auth state, `activeTab` navigation, and 10-second live polling; `src/App.tsx` also handles `/respond/accept/:token` and `/respond/reject/:token` routes for SMS links. (Note: `react-router-dom` is not used.) |
| **Recharts** | `^2.15.0` | Admin analytics visualizations (`src/components/admin/AdminCharts.tsx`). |
| **Lucide React & Canvas Confetti** | `^1.16.0` / `^1.9.4` | Healthcare iconography and donor acceptance celebration feedback. |

---

## 3. Backend Technologies (Verified Implementation)

- **Node.js & Express (`^4.19.2`)**: CommonJS REST API (`src/backend/server.js`) with `trust proxy` enabled for cloud reverse proxies, `cors`, `express-rate-limit` (300 requests / 15 min), `express-async-errors`, and static serving of the built React `dist/` bundle.
- **Multer (`^1.4.5-lts.1`)**: Handles medical prescription document uploads (`src/backend/middleware/upload.js`), served with strict role/ownership authorization via `GET /api/requests/:id/document`.
- **Axios (`^1.7.2`)**: Communicates with the Fast2SMS REST API and the Python FastAPI ML microservice.

---

## 4. MongoDB Architecture & Hosting Selection

### Hosting Recommendation (Non-Atlas MongoDB)
- **Option A — Railway Managed MongoDB Service (Recommended for Simplicity)**:
  - Runs a standard `mongodb://` instance with a persistent disk volume inside the same Railway project as the Express backend and Python ML service—no MongoDB Atlas account required.
- **Option B — Self-Hosted MongoDB 6+/7+ on a Cloud VPS (AWS EC2 / Azure / DigitalOcean / Oracle Cloud)**:
  - Full control over your MongoDB instance with authentication enabled (`authSource=admin`), firewall rules, and TLS, connecting via `mongodb://<user>:<pass>@<vps-host>:27017/bloodguard?authSource=admin`.
- **Why MongoDB is Mandatory**: BloodGuard relies on Mongoose `^8.5.1`, atomic `findOneAndUpdate` locking, TTL indexes (`DonorToken`), and aggregation pipelines (`admin.js`), so no schema changes are needed when moving from local MongoDB to any hosted MongoDB instance.

### Collections (`bloodguard` database)
1. `users`: Patient, Donor, and Admin accounts (`email`, `phone`, `passwordHash`, `roles`, `patientId`, `donorId`, `adminId`, `bloodGroup`, `isAvailable`, `lastDonationDate`, `state`, `district`, `city`).
2. `emergencyrequests`: Request lifecycle (`requestNumber`, `patientId`, `bloodGroup`, `unitsRequired`, `urgency`, `hospitalName`, `status`, `anomalyScore`, `fraudIndicators`, `isFlagged`, `eligibleDonorIds`, `declinedDonorIds`, `releasedDonorIds`, `acceptedByDonorId`, `acceptanceHistory`, `auditTrail`).
3. `donortokens`: One-time expiring SMS response tokens storing `tokenHash` (SHA-256 hex digest), `requestId`, `donorId`, `action` (`accept` | `reject`), `used`, `usedAt`, and `expiresAt` (24-hour TTL index).
4. `donorreceivedrequests`: Per-donor reference tracking (`DN...-RCV-...` and `DN...-ACC-...`).
5. `smslogs`: Audit trail of all Fast2SMS outbound notifications (`sent`, `failed`, provider response, never storing API keys).
6. `hospitals`: Multi-state hospital registry with verification workflow (`verified`, `pending`, `needs_review`).
7. `donor_history_uci`: 748 imported UCI Blood Transfusion Service Center records (kept strictly separate from `users`).
8. `bloodbanks`: Blood bank directory records.

---

## 5. Authentication & Account Preservation

- **Password Hashing**: `bcryptjs` (`^2.4.3`) with cost factor `12` in `UserSchema.pre("save")` (`src/backend/models/User.js`).
- **Tokens**: `jsonwebtoken` (`^9.0.2`) signed with `JWT_SECRET` (default expiry `7d`) containing `{ userId }`, stored in `sessionStorage` (`bg_auth_token`) on the frontend (`src/utils/api.ts`).
- **Role-Based Authorization**: `authenticateToken` and `requireRole(...)` (`src/backend/middleware/auth.js`) support `patient`, `donor`, multi-role `["patient", "donor"]`, and `admin`. Public registration explicitly blocks `admin`.
- **Backup & Safe Migration Scripts**:
  - `src/backend/scripts/backup_db.js` exports all collections losslessly using `bson` `EJSON` into `backups/` (gitignored).
  - `src/backend/scripts/restore_db.js` upserts documents by `_id` using `$setOnInsert` into `TARGET_MONGO_URI`, preserving all existing accounts, emails, roles, and `passwordHash` values without overwriting.

---

## 6. Machine Learning & UCI Blood Transfusion Dataset Verification

### Actual Implementation (`src/backend/ml/`)
- **Framework**: Python 3.12, FastAPI (`fraud_detector.py`), Scikit-Learn (`IsolationForest`), NumPy, Pandas, Joblib (`model.pkl`).
- **Features Evaluated (6D Request-Level Vector)**:
  1. `units_requested`
  2. `requests_last_24h`
  3. `is_rare_blood_group` (`AB-`, `B-`, `O-` with `unitsRequired >= 4`)
  4. `1 - has_complete_phone`
  5. `hour_sin` = `sin(2 * pi * hour_of_day / 24)`
  6. `hour_cos` = `cos(2 * pi * hour_of_day / 24)`
- **Threshold**: Anomaly score normalized to `[0, 1]`; `>= 0.55` (or `predict == -1`) flags the request as `suspicious_review` for Admin inspection. If the Python ML service is unreachable, `src/backend/services/fraudDetection.js` falls back to `ruleBased()`.
- **Anti-Ranking Guarantee**: Isolation Forest evaluates **only requests**, never donors.

### UCI Blood Transfusion Service Center Dataset Verification
- **Source**: https://archive.ics.uci.edu/dataset/176/blood+transfusion+service+center (748 records).
- **Attributes**: `Recency` (months since last donation), `Frequency` (total donations), `Monetary` (total blood in cc), `Time` (months since first donation), and target `whether_donated` (donated in March 2007: `0` or `1`).
- **Actual Usage in Code**:
  - `uci_blood_transfusion.csv` is imported into MongoDB `donor_history_uci` via `src/backend/scripts/import_uci_dataset.js`.
  - In `src/backend/ml/train_model.py`, the dataset is loaded **solely to compute `frequency_donations` summary statistics** (`max_normal_freq = min(2, max(1, int(freq_stats['mean'] / 5)))`) to calibrate normal request frequency bounds.
  - The 1,050 training rows (1,000 normal + 50 anomalous) are **synthetically generated request-level vectors**.
  - **Important Distinction**: The UCI dataset does **not** contain fraud labels, blood groups, phone numbers, or emergency requests, and `whether_donated` is **not** used as a fraud label.

---

## 7. Fast2SMS Public Accept & Reject Workflow

- **Environment Variable**: `PUBLIC_APP_URL` (in `src/backend/utils/url.js`) generates `${PUBLIC_APP_URL}/respond/accept/<token>` and `${PUBLIC_APP_URL}/respond/reject/<token>` (no hardcoded `localhost` in production).
- **Security Controls**:
  - 48-character cryptographically random hex tokens (`crypto.randomBytes(24)`).
  - Only SHA-256 `tokenHash` is persisted in `DonorToken` with a 24-hour TTL index.
  - **No DB mutation on `GET`**: Opening a link opens a confirmation screen (`TokenResponsePage.tsx` via `/respond/:action/:token`, or HTML confirmation form on `GET /api/donors/token-accept/:token` and `GET /api/donors/token-reject/:token`), protecting against SMS link-scanner prefetches.
  - **Atomic Execution on `POST`**: Token is atomically claimed (`used: false -> true`) and `EmergencyRequest` is atomically transitioned (`status: "broadcasting" -> "accepted"`) so concurrent second-donor acceptances are rejected (`409 Conflict`).
  - Rejections add the donor to `declinedDonorIds` while keeping the request `broadcasting` for all other eligible donors.

---

## 8. Key API Endpoints

- **Auth**: `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `PATCH /api/auth/availability`, `PATCH /api/auth/last-donation`
- **Requests**: `POST /api/requests`, `GET /api/requests`, `GET /api/requests/stats`, `POST /api/requests/:id/accept`, `POST /api/requests/:id/decline`, `POST /api/requests/:id/release`, `POST /api/requests/:id/fulfill`, `POST /api/requests/:id/cancel`, `GET /api/requests/:id/document`
- **Donor SMS Tokens & Search**: `GET /api/donors/token-info/:token`, `POST /api/donors/token-confirm/:token`, `GET/POST /api/donors/token-accept/:token`, `GET/POST /api/donors/token-reject/:token`, `GET /api/donors/search`
- **Admin**: `GET /api/admin/stats`, `GET /api/admin/requests`, `POST /api/admin/requests/:id/approve`, `POST /api/admin/requests/:id/reject`, `GET /api/admin/users`, `GET /api/admin/sms/status`, `GET /api/admin/sms/logs`, `POST /api/admin/sms/test`, `GET /api/admin/location-stats`
- **Health**: `GET /api/health`

---

## 9. Environment Variables & Production Deployment Steps

### Required Backend Environment Variables
| Variable | Purpose |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | Server port (e.g., `4000` or platform `$PORT`) |
| `MONGO_URI` | MongoDB Atlas / cloud MongoDB connection string |
| `JWT_SECRET` | Strong random secret (preserve existing if active sessions exist; never commit) |
| `PUBLIC_APP_URL` | Public HTTPS website URL (e.g., `https://bloodguard.onrender.com`) |
| `FAST2SMS_API_KEY` | Fast2SMS API key |
| `ADMIN_PHONE` | 10-digit Indian mobile number for admin SMS alerts |
| `ML_SERVICE_URL` | URL of Python FastAPI ML service (e.g., `https://bloodguard-ml.onrender.com`) |

### Step-by-Step Deployment & Migration
1. **Provision MongoDB Atlas**: Create a free M0 cluster, create a DB user, allow network access (`0.0.0.0/0` or Render egress IPs), and copy the `mongodb+srv://...` URI.
2. **Migrate Existing Local Data Safely**:
   ```bash
   TARGET_MONGO_URI="mongodb://<user>:<pass>@<host>:<port>/bloodguard?authSource=admin" node src/backend/scripts/restore_db.js backups/<latest_backup_folder>
   ```
3. **Deploy to Render (Unified Blueprint `render.yaml`)**:
   - Push the repository to GitHub.
   - In Render Dashboard -> **New Blueprint** -> select the GitHub repo -> Render creates `bloodguard-web` (Node + built React `dist/`) and `bloodguard-ml` (Python FastAPI).
   - Set `MONGO_URI`, `PUBLIC_APP_URL` (the Render web URL), `FAST2SMS_API_KEY`, and `ADMIN_PHONE` in `bloodguard-web` environment variables.
4. **Verify**:
   - Check `GET <PUBLIC_APP_URL>/api/health` (`mongodb: "connected"`).
   - Log in with existing accounts from another laptop and mobile phone.
   - Submit a controlled test request and verify Accept/Reject confirmation pages use `<PUBLIC_APP_URL>/respond/...`.
