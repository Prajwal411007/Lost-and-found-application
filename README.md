# FindIt - Global Lost & Found Platform

A production-grade, responsive, and privacy-preserving web platform for reporting, searching, matching, and recovering lost belongings worldwide, featuring an interactive Campus Navigation mode with walking directions.

---

## 1. Features Delivered

1. **Authentication & Authorization**:
   - Supabase Auth integration: Sign up, Log in, Logout, Email verification notice, Forgot password, Reset password.
   - Profile management: Edit display name, avatar, private phone number, and contact preferences.
   - Route protection: `ProtectedRoute` and `AdminRoute` with 403 Forbidden lockout.
   - Graceful Configuration Fallback: Renders a clean "Configuration Required" screen if Supabase keys are not yet provided.
2. **Global Listings & Search**:
   - Multi-step report wizard for lost and found items.
   - Image upload with client-side file type and 5MB size limit validation.
   - Interactive Leaflet map pin picker with automatic reverse geocoding via OpenStreetMap Nominatim.
   - Mandatory privacy warning on found forms prohibiting government IDs, credit card numbers, or exact residential addresses.
   - Granular browse filters: Keyword search, category, type (lost/found), country/state/city, date range, and pagination.
3. **Transparent Weighted Matching Engine**:
   - Modular architecture behind `MatchStrategy` interface.
   - Weighted scoring dimensions:
     - Text similarity (30%)
     - Category taxonomy match (25%)
     - Geographic proximity using Haversine formula (25%)
     - Date proximity (15%)
     - Attributes match (5%)
   - Full factor breakdown stored in `matches.score_breakdown` with High, Medium, and Low tiers.
   - Triggers on item creation and alerts both parties.
4. **Claims & Safe Return Coordination**:
   - Private ownership claim submission with secret verification answers.
   - Finder reviews verification answers privately with approve/reject decisions.
   - Safe Return Checklist emphasizing public daytime meeting spots and verification checks.
   - "Mark as Returned" flow updating platform resolution stats.
5. **Secure In-App Messaging**:
   - Real-time/polled messaging between verified participants only.
   - Item badge context in active chat, unread count badges, block and report user safety actions.
   - Zero public PII: Phone numbers and emails are never exposed.
6. **Campus Navigation Mode**:
   - Pre-seeded campus hubs (Stanford, MIT, Oxford).
   - Interactive Leaflet map with custom SVG markers for campus buildings, dining commons, libraries, and lost/found items.
   - Building directory search with auto-pan and zoom.
   - Walking directions via Open Source Routing Machine (OSRM) with step-by-step guidance and offline fallback.
7. **Administrative Console & Moderation**:
   - Real database analytics: Total users, items, returned counts, pending claims, and abuse reports.
   - Moderation queue for reviewing flagged listings with dismiss and administrative removal actions.
   - User account suspension (ban/unban) with reason audit logging.
   - Dual security enforcement: Admin checks enforced in Express middleware and Postgres RLS.
8. **Hardened Claim & Anti-Fraud Verification System**:
   - **Hidden Proof Details (Finder Only)**: Finders configure 1 to 3 secret verification proof details (wallpaper, scratches, contents, serials) stored in `item_private_details` protected by strict RLS (accessible ONLY by the finder and admins; never returned in public queries, messages, or notifications).
   - **3-Step Guided Claim Wizard**: Claimants navigate open verification questions, category-specific prompts, and optional proof document uploads (max 5MB, JPG/PNG/WEBP/PDF) with active PII warnings prohibiting unrelated personal sensitive data.
   - **Deterministic Verification Match Engine**: Computes explainable match guidance (`High`, `Medium`, `Low`, `Unmatched`) based on hidden token overlap while strictly penalizing public description mirroring (>50% overlap).
   - **Anti-Fraud Limits & Cooldowns**: 1 active claim per item, max 2 attempts with a mandatory 24-hour cooldown after rejection, platform-wide rejection thresholds (max 3/day, 10/week) triggering automatic temporary locks (`user_claim_locks`), and high-value category restrictions on fresh accounts (<24h). Approving a claim places competing claims on hold.
   - **Mutual Safe Handover**: Handover status reaches `returned` only when BOTH finder and claimant mutually confirm (`finder_confirmed_handover` and `claimant_confirmed_handover`), with a one-click dispute freeze option alerting moderators.
   - **Rule-Based Fraud Engine & Immutable Audit Log**: Automated detection of rapid claims/reports, copy-pasting, description mirroring, and opportunistic reports, with admin actions (Warn, Lock, Suspend, Dismiss) logged into immutable `admin_audit_logs`.
   - **Data Retention**: 90-day retention anonymization routine (`cleanup_expired_claims()`) that strips sensitive proof files and answers from resolved records.
9. **Advanced Features & Visual Polish Pass**:
   - **Smarter Matching Engine**: Hybrid engine combining TF-IDF cosine text similarity with stemming, device/bag synonyms (`mobile/cellphone/smartphone`, `bag/backpack/purse`), color/brand normalization, and 64-bit block-luminance perceptual image hashing (`pHash`) with Hamming distance comparison. Explainable "Why this match?" panel with High/Medium/Low confidence tiers and guidance disclaimer.
   - **Browse Map View**: List vs Map view toggle with privacy-preserved ~1km rounded coordinates, color-coded lost (rose) and found (teal) pins, mini popup item cards, and floating "Search this area" button.
   - **Command Palette & Voice Search**: Accessible `Ctrl+K` modal to search items, navigate pages, switch languages, toggle theme, and Web Speech API microphone voice search (`en-US`, `kn-IN`, `hi-IN`).
   - **Return Timeline Tracker & Confetti Celebrations**: Visual progress tracker on report pages with steps (Reported, Match Suggested, Claim Made, Approved, Handover, Returned) and lightweight celebratory confetti shower on item resolution.
   - **Community Impact & Privacy Opt-in**: Dual opt-in success stories wall (`finder_opt_in` AND `claimant_opt_in`), monthly top finders leaderboard (respecting `leaderboard_opt_in`), and live database activity ticker.
   - **Smart Notifications & Quiet Hours**: Monday weekly digest preference, quiet hours time window schedule (`quiet_hours_enabled`, `quiet_hours_start`, `quiet_hours_end`), and dashboard smart suggestions strip.
   - **Micro-Interactions & Accessibility**: Shimmering skeleton loaders, interactive favorite heart button, mobile bottom navigation bar (`Home`, `Browse`, `Report`, `Messages`, `Profile`), and 4-step onboarding tour replayable from Help.
10. **Safety, Privacy & Governance Suite (Migrations 015–021)**:
   - **"What to do next" Checklist**: Category-specific persistent recovery action checklists after submitting a lost report (`item_checklist_progress`), supporting user-added official authority URLs without hardcoded bank/authority numbers.
   - **Private Sightings & Tips**: Authenticated users can send private sighting tips (`item_sighting_tips`) visible strictly to the report owner, sender, and admins, with rate limits, abuse reporting, and helpful/dismiss toggles.
   - **Client-Side Photo Privacy Blur**: Canvas-based blur editor (`PhotoBlurModal`) in report forms so only the blurred photo ever leaves the browser, with an automatic sensitive-category blur prompt for IDs and cards.
   - **Category-Specific Smart Fields**: Dynamic extra fields stored in `items.smart_fields` (`jsonb`), incorporated into matching explanations while isolating sensitive fields (`serial_or_imei`, `lock_screen`, `contents`, `microchip_id`) into `item_private_details`.
   - **Server-Side Draft Autosave**: Authenticated debounced draft persistence in `report_drafts` (never storing sensitive draft text in `localStorage`) with restore/delete controls and 30-day scheduled expiration (`cleanup_expired_report_drafts()`).
   - **Privacy Centre (`/privacy-centre`)**: Export personal data archive as JSON (`GET /api/privacy/export`), review active sessions & sign out other devices, manage visibility/notification toggles, and safely delete accounts (blocked `409` while any claim or handover is active; anonymises messages and closed claim records).
   - **Accessibility Quick Panel**: Navbar accessibility menu and profile persistence (`profiles.accessibility_prefs`) supporting 3 text sizes, high-contrast mode, reduced motion, and a dyslexia-friendly font stack.
   - **Admin Audit Log & Multilingual Abuse Filters**: Append-only audit logs (`who, what, when, why`, visible only to admins) across moderation actions (hiding listings, suspending users, changing roles, resolving reports), plus configurable blocked words/regex filters (`blocked_terms`) in English, Kannada, and Hindi that flag suspicious listings and messages for review without silently deleting them.

---

## 2. Tech Stack

- **Frontend**: React 18, Vite 5, TypeScript, Tailwind CSS, Lucide React, React Router v6, React Hook Form + Zod, TanStack Query v5, Leaflet.
- **Backend**: Node.js v20.18, Express, TypeScript, Helmet, CORS, Express Rate Limit, Zod validation.
- **Data & Auth**: Supabase (PostgreSQL, Row-Level Security, Auth, Storage bucket `'item-images'`).
- **Testing**: Vitest, React Testing Library, Supertest (214 automated tests passing across 33 suites).

---

## 3. Assumptions & Decisions

1. **Database Migrations via Dashboard**: In accordance with user settings, no Supabase CLI is required. All database schemas are formatted into standard SQL files (`supabase/migrations/001_init.sql`, `002_campus_places.sql`, and `seed.sql`) ready to execute in the Supabase Dashboard SQL Editor.
2. **Missing Keys Fallback**: When `.env` is unconfigured or Supabase keys are missing, the UI presents a helpful **Configuration Required** screen detailing the exact variables needed.
3. **Nominatim & OSRM Polite Usage**: Geocoding and routing requests include custom `User-Agent` headers (`FindIt-GlobalLostAndFoundPlatform/1.0`), client debouncing (400ms), and in-memory LRU caching to respect open-source public API policies. If OSRM is busy or unreachable, the system automatically falls back to straight-line distance and compass bearing guidance.
4. **Email Notifications**: Optional via Resend. If `RESEND_API_KEY` is omitted, email dispatch is skipped silently while keeping in-app notifications fully operational.

---

## 4. Local Setup Guide

### Prerequisites
- Node.js v20.18.0 or higher
- npm v10.8+

### Step 1: Clone and Install
```bash
npm install
```

### Step 2: Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```
Fill in your Supabase credentials:
```env
# Server-only secret credentials (Backend / Vercel Serverless - NEVER expose to browser)
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key

# Client-accessible public keys (Frontend Vite bundle)
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-anon-key

# URLs
PORT=3001
FRONTEND_URL=http://localhost:5173
```

> [!IMPORTANT]
> **Backend Host Environment Note**: In production (Vercel Serverless Functions or Render/Node host), you **must** also add the exact same server variables (`SUPABASE_URL` or `VITE_SUPABASE_URL`, plus `SUPABASE_SERVICE_ROLE_KEY`) in your backend host's **Environment Variables** settings. `SUPABASE_SERVICE_ROLE_KEY` must never use `VITE_` and is never bundled into the frontend.

### Step 3: Run Database Migrations in Supabase Dashboard
Go to your Supabase project's **SQL Editor** and run the files in the following order:
1. `supabase/migrations/001_init.sql`: Core schema, enums, tables, RLS policies, storage bucket, triggers, and category seed.
2. `supabase/migrations/002_campus_places.sql`: Campus places and building landmarks schema and seeds.
3. `supabase/migrations/003_more_categories.sql`: Additional category taxonomy.
4. `supabase/migrations/004_registered_items.sql`: QR item tags and registered items.
5. `supabase/migrations/005_multilingual_support.sql`: Profiles language preference (en, kn, hi).
6. `supabase/migrations/006_contact_sharing.sql`: Mutual contact exchange permissions.
7. `supabase/migrations/007_hotspots_and_analytics.sql`: Privacy-preserving cluster analytics.
8. `supabase/migrations/008_organizations_desks.sql`: Verified drop-off desks and organization management.
9. `supabase/migrations/009_fraud_flags.sql`: Duplicate and fraud moderation flags.
10. `supabase/migrations/010_item_reviews.sql`: Community thank-you reviews.
11. `supabase/migrations/011_claim_verification_hardening.sql`: Hardened claim verification system (item private details with RLS, proof files, match scoring, mutual safe handover, temporary claim locks, immutable admin audit logs, and 90-day retention cleanup).
12. `supabase/migrations/012_advanced_features_and_polish.sql`: Smarter matching columns (`image_phash`, `color`, `brand`, `confidence_tier`), community impact stories (`community_stories`), and quiet hours / weekly digest preferences.
13. `supabase/migrations/013_fix_items_rls_and_grants.sql`: Ensures safe `authenticated`/`anon` table grants and RLS policies on `items`.
14. `supabase/migrations/014_performance_matching_jobs_and_maps.sql`: Composite & geo bounding-box indexes, `search_vector` + `normalized_tokens` columns, `find_match_candidates` pre-filtering RPC, `match_jobs` background retry queue (RLS locked), and claim reminder tracking.
15. `supabase/migrations/015_lost_checklist.sql`: Persistent per-user "What to do next" checklist table (`item_checklist_progress`) with owner/admin RLS.
16. `supabase/migrations/016_sightings_tips.sql`: Private sighting tips table (`item_sighting_tips`) with owner/sender/admin RLS.
17. `supabase/migrations/017_category_smart_fields.sql`: Adds `items.smart_fields` (`jsonb`) + GIN index.
18. `supabase/migrations/018_report_drafts.sql`: Server-side `report_drafts` table (owner-only RLS) and 30-day expiry cleanup function.
19. `supabase/migrations/019_privacy_centre.sql`: Adds `profiles.profile_visibility`, `user_sessions` (owner RLS), and safe `ON DELETE SET NULL` foreign keys for account anonymisation.
20. `supabase/migrations/020_accessibility_settings.sql`: Adds `profiles.accessibility_prefs` JSONB column with schema validation.
21. `supabase/migrations/021_admin_audit_abuse_filters.sql`: Adds `moderation_flagged` columns on `items`/`messages`, `blocked_terms` (admin RLS), and starter English/Kannada/Hindi scam filters.
22. `supabase/seed.sql` (Optional Demo Data): Creates test users in `auth.users`, profiles, sample items, realistic matches, and claims.

Verify Postgres query plans in Supabase SQL Editor with `scripts/explain-queries.sql`, or run performance benchmarks locally against a temporary 50,000-item dataset with:
```bash
npm run bench
npm run bench:clean
```

> [!CAUTION]
> **DEMO ONLY — NEVER RUN SEED AGAINST PRODUCTION**  
> `supabase/seed.sql` is strictly intended for local development and test environments. It creates pre-seeded accounts with fixed UUIDs and well-known passwords. **Never run `seed.sql` against a production database.**

#### Pre-Configured Demo Accounts (Development Only)
When `supabase/seed.sql` is executed, the following demo accounts are created and pre-confirmed for immediate login:

| Email | Password | Role | Permissions / Purpose |
| :--- | :--- | :--- | :--- |
| `admin@lostandfound.local` | `AdminDemo123!` | `admin` | Full admin privileges (`/admin` console, moderation queue, user management) |
| `alex.reporter@example.com` | `AlexDemo123!` | `user` | Reporter demo user (owns lost MacBook report & brown wallet report) |
| `sarah.finder@example.com` | `SarahDemo123!` | `user` | Finder demo user (owns found MacBook report & car key fob report) |

### Step 4: Run Development Servers
Start both the Vite frontend (`http://localhost:5173`) and Express API backend (`http://localhost:3001`):
```bash
npm run dev
```

Or start them individually:
```bash
npm run dev:client  # Vite dev server on port 5173
npm run dev:server  # Express API on port 3001
```

### Step 5: Run Automated Tests
```bash
npm test
```

---

## 5. Deployment Guide

### Frontend Deployment on Vercel
1. Link your repository to Vercel.
2. **Framework Preset**: Vite
3. **Build Command**: `npm run build:client`
4. **Output Directory**: `dist`
5. **Environment Variables**:
   - `VITE_SUPABASE_URL`: Your Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY`: Your Supabase Public Anon Key
6. Configure rewrites in `vercel.json` for single-page routing:
```json
{
  "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }]
}
```

### Backend Deployment on Render
1. Create a new **Web Service** pointing to the repository.
2. **Runtime**: Node
3. **Build Command**: `npm install && npm run build:server`
4. **Start Command**: `npm start`
5. **Environment Variables**:
   - `NODE_ENV`: `production`
   - `PORT`: `3001`
   - `SUPABASE_URL`: Your Supabase Project URL
   - `SUPABASE_SERVICE_ROLE_KEY`: Your Supabase Service Role Secret Key
   - `FRONTEND_URL`: URL of your deployed Vercel frontend (e.g. `https://findit.vercel.app`)
   - `RESEND_API_KEY`: (Optional) For transactional email alerts

### CORS & Supabase Redirect Checklist
- [ ] Add your production frontend URL to the CORS allowed origins in `server/app.ts` / `FRONTEND_URL`.
- [ ] In the Supabase Dashboard (**Authentication -> URL Configuration**):
  - Add your production frontend URL to **Site URL**.
  - Add `https://<your-vercel-domain>/reset-password` and `https://<your-vercel-domain>/login` to **Redirect URLs**.

# Lost-and-found-application
