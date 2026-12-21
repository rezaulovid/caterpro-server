# CaterPro API (`caterpro-server`)

Express 5 + TypeScript + MongoDB backend for **CaterPro**, a catering service management platform (Assignment 10). It provides the REST API for the BetterAuth-powered Next.js client in `../caterpro-client`.

- **Auth:** BetterAuth-issued JWTs verified against BetterAuth's JWKS endpoint; roles and account status are always resolved from the `user` collection.
- **Data:** MongoDB native driver v7 (no Mongoose). Uses the shared `caterpro` database and the BetterAuth `user` collection.
- **Validation:** Zod request schemas with a consistent success/error envelope.
- **Payments:** SSLCommerz hosted checkout with server-side validation, idempotent IPN/callbacks, and no client-trusted amounts.
- **AI:** Gemini-powered CaterPro Assistant grounded in the live public package catalogue; API key stays on the server.
- **Security:** Helmet, CORS allowlist, global + route-level rate limits, RBAC and ownership checks on every protected resource.

---

## 1. Getting started

### Prerequisites

- Node.js **>= 20.11**
- A running MongoDB instance (local or Atlas)
- The BetterAuth client running (for real sign-in/JWT issuance)

### Setup

```bash
cd caterpro-server
npm install
cp .env.example .env   # fill in real values; never commit .env
npm run seed           # upserts the five required categories (no users)
npm run dev            # http://localhost:5000
```

Check the API is alive:

```bash
curl http://localhost:5000/api/health
```

`GET /api/health` reports `status`, `environment`, database connectivity and whether the payments/assistant features are configured.

> Users are **not** seeded. Sign up through the BetterAuth client; every self-registration defaults to `customer`. An existing admin promotes managers/admins via `PATCH /api/admin/users/:id/role` (or BetterAuth's admin plugin).

### Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start with `tsx watch` on `PORT` |
| `npm run build` | Compile `src/` to `dist/` |
| `npm start` | Run the compiled server (`dist/index.js`) |
| `npm run seed` | Upsert the five default categories idempotently |
| `npm run typecheck` | Type-check `src/` and `tests/` (`tsconfig.json` + `tsconfig.test.json`) |
| `npm run lint` | ESLint over the workspace |
| `npm test` | Integration tests (Vitest + Supertest + in-memory MongoDB) |

---

## 2. Environment variables

Copy `.env.example` to `.env`. Blank optional values (for example `GEMINI_API_KEY=`) are treated as unset. Secrets belong only in `.env`/deployment secrets.

| Variable | Required | Default | Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | no | `development` | `development` / `test` / `production` |
| `PORT` | no | `5000` | API port |
| `MONGODB_URI` | **yes** | — | MongoDB connection string |
| `MONGODB_DB` | no | `caterpro` | Shared with the client |
| `CLIENT_ORIGIN` | no | `http://localhost:3000` | Comma-separated allowed browser origins; falls back to `CLIENT_URL` |
| `API_PUBLIC_URL` | no | `http://localhost:5000` | Public API origin used to build SSLCommerz IPN/callback URLs; falls back to `API_BASE_URL` |
| `BETTER_AUTH_URL` | no | `http://localhost:3000` | BetterAuth origin; JWKS is `${BETTER_AUTH_URL}/api/auth/jwks` |
| `BETTER_AUTH_JWKS_URL` | no | derived | Override only for non-standard JWKS hosting |
| `BETTER_AUTH_JWT_ISSUER` | no | `BETTER_AUTH_URL` | Expected `iss`; BetterAuth's JWT plugin default |
| `BETTER_AUTH_JWT_AUDIENCE` | no | `BETTER_AUTH_URL` | Expected `aud`; BetterAuth's JWT plugin default |
| `GEMINI_API_KEY` | no | — | Enables `/api/assistant/chat`; endpoint returns 503 when unset |
| `GEMINI_MODEL` | no | `gemini-2.0-flash` | Gemini model name |
| `SSLCOMMERZ_STORE_ID` | no | — | Enables payment initiation together with the password |
| `SSLCOMMERZ_STORE_PASSWORD` | no | — | SSLCommerz store password |
| `SSLCOMMERZ_IS_LIVE` | no | `false` | `true` selects the live gateway origin |
| `PAYMENT_CURRENCY` | no | `BDT` | Currency sent to SSLCommerz |
| `SSLCOMMERZ_BASE_URL` | no | sandbox/live | Optional gateway origin override (proxy/local mock) |
| `CLIENT_PAYMENT_SUCCESS_URL` | no | `http://localhost:3000/payment/success` | Browser redirect after success callback |
| `CLIENT_PAYMENT_FAIL_URL` | no | `http://localhost:3000/payment/failed` | Browser redirect after failed callback/cancel/error |
| `CLIENT_PAYMENT_CANCEL_URL` | no | `http://localhost:3000/payment/cancelled` | Browser redirect after cancel callback |

---

## 3. API conventions

### Base URL

All routes are mounted under `/api`. `GET /` returns API metadata.

### Response envelope

Success (single resource / action):

```json
{ "success": true, "data": { ... } }
```

Success (list):

```json
{
  "success": true,
  "data": [ ... ],
  "pagination": { "page": 1, "limit": 12, "total": 40, "totalPages": 4 }
}
```

Error:

```json
{
  "success": false,
  "error": { "message": "...", "code": "VALIDATION_ERROR", "details": [] }
}
```

`GET /api/notifications` also includes a top-level `unreadCount`.

Common status codes: `400` bad request, `401` missing/invalid token, `403` role/ownership/deactivated account or CORS origin, `404` not found, `409` conflict (duplicate, invalid state), `422` validation error, `429` rate limited, `503` optional feature not configured.

### Authentication & RBAC

1. Clients send `Authorization: Bearer <BetterAuth JWT>`.
2. The API verifies the JWT signature, `iss` and `aud` against BetterAuth's remote JWKS (`jose`). No signing secret is shared with the API.
3. The token's `sub` is looked up in the `user` collection. The API **never trusts role or account-status claims from the token**; the live `user.role`, `isActive` and `banned` values decide access. Deactivated/banned users get `403`.
4. `normalizeRole` maps stored roles into three API roles, with the highest privilege winning for comma-separated BetterAuth multi-roles:

| API role | Accepted stored values | Value written by admin role changes |
| --- | --- | --- |
| `manager` | `manager`, `catering_manager`, `cateringmanager` | `catering_manager` (matches the client's BetterAuth admin-plugin roles) |
| `admin` | `admin`, `administrator` | `admin` |
| `customer` | `customer`, `user`, missing/unknown | `customer` |

Unknown or missing roles fall back to `customer` (least privilege).

#### Role permissions at a glance

| Capability | Customer | Manager | Admin |
| --- | :---: | :---: | :---: |
| Browse public catalogue / reviews / assistant | Yes | Yes | Yes |
| Create booking, cancel own Pending booking, pay own Completed booking, write review, view own analytics/notifications/profile | Yes | — | — |
| Create packages, manage own packages/bookings, accept/reject & progress own bookings, view own manager analytics/reviews | — | Yes | — |
| Categories CRUD, package moderation (any package, featured flag, status/visibility), all users/managers/bookings/transactions, review approval, admin analytics, role/status management | — | — | Yes |
| Profile view/update | Yes | Yes | Yes |

Managers cannot act on other managers' packages, bookings, transactions or reviews. Admins cannot change their own role or deactivate themselves.

---

## 4. BetterAuth client integration

The existing client (`../caterpro-client/lib/auth.ts`) currently configures BetterAuth with the MongoDB adapter and admin plugin (`roles: admin`, `catering_manager`, `customer`), but **does not yet enable the JWT plugin**. The client repo was not modified by this backend task. To connect it:

1. **Enable the JWT plugin** in `caterpro-client/lib/auth.ts`:

   ```ts
   import { jwt } from "better-auth/plugins";

   export const auth = betterAuth({
     // ...
     plugins: [
       admin({ defaultRole: "customer", adminRoles: ["admin"], roles }),
       jwt(),
     ],
   });
   ```

   The BetterAuth JWT plugin signs tokens with `iss` and `aud` equal to the auth server's `BASE_URL`. Make sure `baseURL` / `BETTER_AUTH_URL` is the same public origin the API uses in its `BETTER_AUTH_URL` (e.g. `http://localhost:3000`).

2. **Run the BetterAuth schema migration** (`npx auth migrate` or generate) so the plugin's JWKS keys are stored. Verify `GET /api/auth/jwks` on the client returns `{ "keys": [...] }`.

3. **Add the client plugin** in `caterpro-client/lib/auth-client.ts`:

   ```ts
   import { jwtClient } from "better-auth/client/plugins";

   export const authClient = createAuthClient({
     plugins: [adminClient(), jwtClient()],
   });
   ```

4. **Fetch a JWT and call the API**:

   ```ts
   const { data } = await authClient.token(); // { token: "..." }
   await fetch(`${process.env.NEXT_PUBLIC_API_URL}/api/bookings`, {
     headers: { Authorization: `Bearer ${data?.token}` },
   });
   ```

   Tokens are short-lived (BetterAuth default 15 minutes), so request a fresh token before API calls or after `401`. The existing route handler at `app/api/auth/[...all]/route.ts` already serves the auth endpoints including `/api/auth/jwks` once the plugin is added.

5. **Role fields:** the API reads `role`, `isActive`, `banned` from the BetterAuth `user` document. `role` values `catering_manager` and `manager` are both accepted. The client's `lib/auth-roles.ts` already normalises `"manager"` to `"catering_manager"`, so users promoted through the API work in the client UI. `phone` and `address` are optional on `user`; if the sign-up form should capture them, add them as BetterAuth `user.additionalFields`, otherwise `PATCH /api/profile` writes them directly.

6. **CORS:** add the API origin to `CLIENT_ORIGIN`; the API allows only listed origins with `Authorization` and `Content-Type` headers.

---

## 5. API reference

### Health

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/health` | Public | DB ping, feature flags |

### Contact

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| POST | `/api/contact` | Public | Validates and stores a contact inquiry; limited to 5 requests per IP every 15 minutes. No email is sent. |

Request body: `name`, `email`, `subject`, and `message` are required; `phone` is optional.

### Categories

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/categories` | Public | Active categories; admins may pass `includeInactive=true` |
| POST | `/api/categories` | Admin | `name`, `description`, optional `slug`, `image`, `icon`, `isActive` |
| PATCH | `/api/categories/:id` | Admin | Partial update; slug conflicts return `409` |
| DELETE | `/api/categories/:id` | Admin | Refused while packages still reference it |

Seeded slugs: `wedding`, `corporate`, `birthday`, `outdoor`, `family`.

### Packages

Public visibility requires `status: "published"`, `isVisible: true` and an active, non-banned manager. Hidden/archived packages are visible to their owning manager and admins.

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/packages` | Public | Query: `search`, `category` (slug/name/id), `minPrice`, `maxPrice`, `sort=price-asc\|price-desc\|newest\|name`, `featured`, `managerId`, `page`, `limit`; admins add `includeHidden=true` |
| GET | `/api/packages/:id` | Public / owner / admin | Non-public packages are hidden from the public (404) |
| POST | `/api/packages` | Manager | `name`, `description`, 1+ embedded `menuItems`, `categoryId`, `image`, `pricePerPerson`, `minimumGuests`; `featured` is ignored for managers |
| PATCH | `/api/packages/:id` | Owner manager / Admin | Managers edit their own packages; only admins may set `featured` or `status` (`draft`/`published`/`archived`) |
| DELETE | `/api/packages/:id` | Owner manager / Admin | Deletes packages with no bookings; **archives** (`status: archived`, hidden) when any booking exists |

### Bookings

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| POST | `/api/bookings` | Customer | `packageId`, `eventType`, future `eventDate`, `location`, `guestCount`, optional `specialInstructions` |
| GET | `/api/bookings` | Authenticated | Customers see their own; managers their own; admins all. Filters: `status`, `paymentStatus`, `search`, `managerId`, `customerId`, `eventDateFrom`, `eventDateTo`, `awaitingPayment`, `sort=newest\|oldest\|event-date`, `page`, `limit` |
| GET | `/api/bookings/:id` | Owner / assigned manager / Admin | Returns `allowedActions` for the viewer |
| PATCH | `/api/bookings/:id/cancel` | Owning customer (Pending only) / Admin | Optional `{ reason }` |
| PATCH | `/api/bookings/:id/decision` | Assigned manager / Admin | `{ action: "accept" \| "reject", reason? }` on Pending requests |
| PATCH | `/api/bookings/:id/status` | Assigned manager / Admin | `{ status: "Preparation" \| "In Progress" \| "Completed" }`, one step at a time |

**Business rules enforced server-side:**

- `totalAmount` is always `pricePerPerson × guestCount` from the package snapshot; clients cannot submit or negotiate a price.
- A package's price/menu/category is copied into an immutable `packageSnapshot` at booking time, so later package edits do not alter existing bookings.
- Lifecycle: `Pending → Confirmed` (manager accepts) `→ Preparation → In Progress → Completed`. `Pending → Rejected` on manager rejection; customers may cancel only while `Pending`. No backward or skipped transitions.
- Payment is separate from event status and is only allowed after `Completed`; there are no quotations, negotiations, advance or partial payments.
- Every transition is recorded in `statusHistory`; `rejectionReason` is kept for rejected requests.

### Payments (SSLCommerz)

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| POST | `/api/payments/initiate` | Customer | `{ bookingId }`; only own `Completed` booking with `paymentStatus !== "Paid"`; returns gateway redirect URL and transaction id |
| GET | `/api/payments` | Authenticated | Customers see their own, managers payments for their bookings, admins all. Filters: `status`, `search`, `managerId`, `bookingId`, `paymentMethod`, `dateFrom`, `dateTo`, `sort`, `page`, `limit` |
| GET | `/api/payments/:id` | Owner / related manager / Admin | Transaction detail |
| POST | `/api/payments/ipn` | SSLCommerz | Server-to-server IPN; validates the signed payload and acknowledges with `VALID` or `FAIL` |
| ALL | `/api/payments/callback/success` | Browser from gateway | Validates `val_id` server-side, then redirects to `CLIENT_PAYMENT_SUCCESS_URL` |
| ALL | `/api/payments/callback/fail` | Browser from gateway | Redirects to `CLIENT_PAYMENT_FAIL_URL` |
| ALL | `/api/payments/callback/cancel` | Browser from gateway | Redirects to `CLIENT_PAYMENT_CANCEL_URL` |
| GET | `/api/admin/transactions/summary` | Admin | Transaction counts and amounts by status; received revenue excludes records in `Refunded` status |
| GET | `/api/admin/transactions` | Admin | Paginated transaction listing with status, method, date-range, manager and text-search filters |
| GET | `/api/admin/transactions/:id` | Admin | Booking/package detail and allowlisted gateway verification fields; raw gateway payloads and checkout secrets are not returned |
| GET | `/api/admin/awaiting-payments` | Admin | Completed bookings whose payment status is not `Paid` |

Refunds are not integrated with the current gateway service. The admin dashboard does not expose a refund action or manually mutate transaction status; refunds must not be represented as complete without a gateway-verified refund flow.

Gateway URLs registered with SSLCommerz during initiation:

- `ipn_url`: `${API_PUBLIC_URL}/api/payments/ipn`
- `success_url`: `${API_PUBLIC_URL}/api/payments/callback/success`
- `fail_url`: `${API_PUBLIC_URL}/api/payments/callback/fail`
- `cancel_url`: `${API_PUBLIC_URL}/api/payments/callback/cancel`

Server-side verification and idempotency:

- Only the gateway's validator endpoint (`/validator/api/validationserverAPI.php`) can mark a transaction `Paid`; the IPN/callback payload is never trusted on its own. Verification requires a valid IPN signature (for IPNs), a `VALID`/`VALIDATED` gateway status, matching `tran_id` and `val_id`, an exact amount match to the stored booking total, and the expected currency.
- A transaction starts `Pending`; validation moves it to `Paid`/`Failed`. Booking `paymentStatus` reflects the latest attempt (`Pending`, then `Paid`/`Failed`).
- Transaction IDs use cryptographic randomness and have a unique index. The gateway validation ID is stored with a verified payment.
- A partial unique index allows at most one `Paid` transaction per booking. Repeated IPN/callbacks are idempotent; a new attempt is blocked once the booking is `Paid`, and duplicate successful notifications mark later attempts `Failed` and flag possible refunds.
- Payment initiation returns `503` while `SSLCOMMERZ_STORE_ID`/`SSLCOMMERZ_STORE_PASSWORD` are not configured.
- Development should use sandbox credentials with `SSLCOMMERZ_IS_LIVE=false`; production callback/IPN URLs must be publicly reachable over HTTPS.
- Optional `SSLCOMMERZ_BASE_URL` overrides the sandbox/live origin for local mocks or proxies; production should leave it unset.

### Reviews

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/reviews` | Public | Non-admins always receive `approved` reviews. Query: `status` (admin moderation), `packageId`, `managerId`, `page`, `limit` |
| GET | `/api/reviews/mine` | Customer | Customer's own reviews |
| POST | `/api/reviews` | Customer | `{ bookingId, rating (1-5), review (>=10 chars) }` for the customer's own `Completed` booking; starts as `pending` |
| PATCH | `/api/reviews/:id/approval` | Admin | `{ status: "approved" \| "pending" \| "rejected" }` |

### Manager

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/manager/packages` | Manager | Own packages, including hidden/draft/archived; `search`, `page`, `limit` |
| GET | `/api/manager/reviews` | Manager | Reviews for the manager's business |

### Admin

All `/api/admin/*` routes require the `admin` role.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/admin/users` | `search`, `role`, `isActive`, `page`, `limit` |
| GET | `/api/admin/users/:id` | User detail |
| PATCH | `/api/admin/users/:id/role` | `{ role: "customer" \| "manager" \| "admin" }`; cannot change own role; promotes create a manager profile; demotions keep the profile; writes audit log + notification |
| PATCH | `/api/admin/users/:id/status` | `{ isActive: boolean }`; cannot deactivate self |
| GET | `/api/admin/managers` | Managers with package/booking/revenue stats |
| GET | `/api/admin/managers/:id` | Manager detail with packages (including archived) and bookings |
| GET | `/api/admin/packages` | Moderation list including hidden/archived packages |
| GET | `/api/admin/packages/:id` | Package detail |
| PATCH | `/api/admin/packages/:id` | Moderate/update any package (`status`, `featured`, etc.) |
| GET | `/api/admin/bookings` | All bookings with the booking list filters |
| GET | `/api/admin/awaiting-payments` | Completed bookings not yet `Paid` |
| GET | `/api/admin/transactions` | All payment transactions with payment list filters |
| GET | `/api/admin/transactions/:id` | Transaction detail |

Admin overview analytics also track users, managers, packages, bookings, completed events, total received revenue (validated `Paid` transactions only) and awaiting payments.

### Analytics

All routes require authentication; each role only sees its own scope.

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/analytics/customer/overview` | Customer | Own booking/payment/review summary |
| GET | `/api/analytics/manager/overview` | Manager | Own packages, bookings, revenue, awaiting payment |
| GET | `/api/analytics/manager/monthly-revenue` | Manager | `?months=12` (1-24) |
| GET | `/api/analytics/manager/status-distribution` | Manager | Own booking status counts |
| GET | `/api/analytics/admin/overview` | Admin | Platform totals, role counts, recent bookings |
| GET | `/api/analytics/admin/monthly-revenue` | Admin | `?months=12` (1-24) |
| GET | `/api/analytics/admin/status-distribution` | Admin | Booking status counts |
| GET | `/api/analytics/admin/popular-packages` | Admin | `?limit=5` (1-20) |
| GET | `/api/analytics/admin/bookings-per-manager` | Admin | Manager booking leaderboard |

All analytics are computed with MongoDB aggregation pipelines. Revenue counts **only** validated `Paid` transactions; awaiting payment means `Completed` with `paymentStatus !== "Paid"`.

### Notifications & profile

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/notifications` | Authenticated | Own notifications, `unreadCount`, pagination |
| PATCH | `/api/notifications/read-all` | Authenticated | Marks all own notifications read |
| PATCH | `/api/notifications/:id/read` | Authenticated | Marks one own notification read |
| GET | `/api/profile` | Authenticated | User profile, role, `managerProfile` for managers |
| PATCH | `/api/profile` | Authenticated | Common: `name`, `image`, `phone`, `address`; managers add `businessName`, `businessDescription`, `contactNumber`, `businessAddress`, `businessImage` (business fields ignored for non-managers) |

### AI Assistant

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| POST | `/api/assistant/chat` | Public | Rate limited to 20 requests/minute per IP |

Request body:

```json
{
  "messages": [
    { "role": "user", "content": "Birthday party for 80 guests under 40,000 BDT?" }
  ]
}
```

- Uses Gemini `generateContent` with `GEMINI_API_KEY` server-side only.
- System instruction restricts answers to a live JSON snapshot of up to 40 publicly visible packages and CaterPro's real workflow/price rules.
- Returns `{ reply, groundedPackages }`.
- `503` if `GEMINI_API_KEY` is unset; `502` if Gemini fails or returns no usable answer; `422` for invalid/empty message arrays; `429` when rate limited.

---

## 6. Data model & indexes

MongoDB collections (see `src/db/collections.ts` and `src/types/models.ts`):

| Collection | Purpose |
| --- | --- |
| `user` | BetterAuth users (shared with client): `role`, `isActive`, `banned`, optional `phone`/`address`/`image` |
| `managerProfile` | Catering business profile per manager (1:1 `userId`) |
| `category` | Catering categories (`slug` unique) |
| `package` | Packages with embedded `menuItems`, denormalized category fields, `status`, `isVisible`, `featured` |
| `booking` | Immutable `packageSnapshot`, `totalAmount`, `status`, `paymentStatus`, `statusHistory`, `rejectionReason` |
| `transaction` | SSLCommerz attempts (`Pending`/`Paid`/`Failed`/`Refunded`), `tranId`, `valId`, `bankTranId`, gateway payload references |
| `review` | Customer review tied to a booking and package/manager; moderation status |
| `notification` | In-app notifications per user |
| `auditLog` | Admin/account audit entries (role changes, activation changes, etc.) |

`ensureIndexes()` runs at startup (and before seeding) to create unique/query indexes, including the unique `tranId`, the partial unique index enforcing at most one `Paid` transaction per booking, and category/package/booking/review indexes.

---

## 7. Project structure

```text
caterpro-server/
├── src/
│   ├── app.ts                 # Express app factory (helmet, CORS, rate limit, routes)
│   ├── index.ts               # Startup: DB connect, indexes, listen, graceful shutdown
│   ├── config/env.ts          # Zod-validated environment config
│   ├── db/                    # Mongo connection, collection accessors, indexes
│   ├── lib/                   # JWT/JWKS, role normalisation, HTTP helpers, audit, notifications, booking rules
│   ├── middleware/            # Auth/RBAC, validation, error handling
│   ├── routes/                # Route modules mounted under /api
│   ├── services/              # Business logic (packages, bookings, payments, analytics, assistant, admin…)
│   ├── validators/            # Zod request schemas
│   ├── types/models.ts        # Domain/document types
│   └── scripts/seed.ts        # Category seed
├── tests/api.integration.test.ts
├── tsconfig.json              # Build config (src)
├── tsconfig.test.json         # No-emit typecheck for src + tests + vitest config
├── vitest.config.ts
├── eslint.config.mjs
├── .env.example
└── README.md
```

---

## 8. Tests

```bash
npm test
```

The integration suite (`tests/api.integration.test.ts`) runs against **mongodb-memory-server** (no local MongoDB required after the first run downloads and caches the binary), a local JWKS server standing in for BetterAuth's `/api/auth/jwks`, and a fake SSLCommerz gateway. It covers:

- health, public categories, RBAC on package creation and `featured` moderation
- package search/filter/sort/pagination, hidden/archived visibility rules, archive-instead-of-delete
- booking lifecycle, server-computed totals, ownership checks, invalid transition rejection
- review creation constraints and admin moderation
- payment initiation, IPN validation, callbacks, duplicate/idempotency handling
- analytics and revenue rules
- admin user/manager management, profile updates, notifications, assistant error paths
- BetterAuth role compatibility (`catering_manager`), JWT issuer/audience verification, and promotion persistence

Current status: **37 tests passing** (`npm test`); backend typecheck and production compilation also pass.

---

## 9. Current limitations / follow-ups

- **Client not wired yet:** `caterpro-client` still needs the `jwt()` / `jwtClient()` additions and bearer-token wiring described in section 4. No client files were changed in this server task.
- **Real MongoDB not exercised locally:** development used the in-memory test database; run `npm run seed` and `npm run dev` against a real MongoDB instance before deployment.
- **Payments:** store credentials must be supplied via environment variables; without them `/api/payments/initiate` responds `503`. In production set the SSLCommerz IPN URL to a publicly reachable HTTPS `API_PUBLIC_URL`.
- **Assistant:** requires `GEMINI_API_KEY`; when absent the endpoint reports `503` and the client should hide/disable the chat.
