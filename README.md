# Dindigul Auto Karan — Node.js + MongoDB backend

Port of the FastAPI/PostgreSQL backend to **Express 5 + Mongoose 9** (plain ESM JavaScript, Node ≥ 20.11).
The HTTP API is unchanged: same paths, snake_case JSON, error envelope
`{error:{code,message,details,request_id}}`, UUID-string ids, `DAK_` env prefix, WebSockets at
`/ws/v1/ride/{id}?token=` and `/ws/v1/admin?token=`.

## Run

```bash
cp .env.example .env      # fill in secrets
npm install
npm run db:indexes        # optional: server also builds indexes at startup
npm start                 # or: npm run dev
npm test                  # unit tests always; integration tests need MongoDB (see below)
npm run lint
```

## Deploy to Vercel

Import `node-backend` as the Vercel project root (or set the project Root Directory to
`node-backend`). The `api/[...path].js` Vercel function forwards all paths to the Express handler in
`index.js`; run it locally with `npm start` (or `npm run dev`). It starts the standalone Node server
when invoked directly and exports the serverless handler when loaded by Vercel. For local Vercel
emulation, install the Vercel CLI and run `npm run vercel:dev`.

Set the production environment variables in Vercel Project Settings, including at minimum
`DAK_APP_ENV=production`, a strong `DAK_SECRET_KEY`, `DAK_MONGODB_URI`, allowed
`DAK_CORS_ORIGINS`, and Cloudinary credentials with `DAK_STORAGE_BACKEND=cloudinary`. Vercel's
filesystem is ephemeral, so local uploads are rejected in production. WebSocket routes are not
served by Vercel Functions; use a separate persistent WebSocket service if those live updates are
required. The standalone server continues to provide WebSockets and the periodic stale-availability
cleanup. The function initializes MongoDB, indexes, reference data, and the configured seed admin
once per warm runtime instance.

For local MongoDB Atlas SRV DNS issues, `DAK_DNS_SERVERS` sets Node's DNS resolver list
(default `8.8.8.8,8.8.4.4`). The network must allow DNS traffic to those resolvers.

For local MongoDB Atlas SRV DNS issues, `DAK_DNS_SERVERS` sets Node's DNS resolver list
(default `8.8.8.8,8.8.4.4`). The network must allow DNS traffic to those resolvers.

Integration tests use `mongodb-memory-server` (downloads a mongod binary) or an existing server via
`DAK_TEST_MONGODB_URI=mongodb://127.0.0.1:27017/dak_test`. **They drop the database they connect to.**
Without MongoDB they are skipped.

## Configuration changes

| Python | Node |
|---|---|
| `DAK_DATABASE_URL` | `DAK_MONGODB_URI` (default `mongodb://127.0.0.1:27017/dak`) |
| `DAK_DB_POOL_SIZE` | same (`maxPoolSize`) |
| Redis settings | removed (they were configured but never used) |

Everything else keeps its name.

## Data model

* `_id` is a UUID string (exposed as `id`), so ids in URLs and JWTs are unchanged. Field names stay snake_case.
* 31 SQL tables → 29 collections. Vehicle and availability are embedded in `drivers`; `drivers.last_location`
  is the newest GPS point (the `driver_locations` collection stays as append-only history).
* Money is Decimal128 (decimal.js in code). `*_json` columns remain JSON strings.
* Partial unique indexes replace SQL UNIQUE-with-NULLs; TTL indexes expire OTP sessions, reset tokens,
  refresh tokens and admin sessions. `autoIndex` is off; indexes are built explicitly at startup.
* No transactions are required (works on standalone `mongod`): ride accept, refresh rotation, OTP attempts,
  promo use and status changes use atomic conditional updates.

## Intentional behaviour changes vs. the Python code

1. Promo `used_count` is consumed when a ride is created, not on every estimate.
2. Night fare honours `night_start_hour`/`night_end_hour` (Python hard-coded 22/6).
3. Razorpay checkout signature is verified with the key secret (Python used the webhook secret when set).
4. Driver "today" earnings use the IST day boundary.
5. Global rate limit returns a proper 429 envelope (Python returned 500).
6. Admin login does a dummy bcrypt compare for unknown emails; failures are counted atomically.
7. OTP attempts are counted atomically.
8. CSV/XLSX exports neutralise formula-injection strings.
9. Push notifications are dispatched after the data is saved (Python dispatched before commit).
10. Uploaded images keep their real format, are auto-oriented, and the real content type is checked.
11. Duplicate unique keys return 409; Mongoose validation errors return 422.
12. List endpoints batch driver lookups (no N+1). Idempotent replays of `POST /rides` don't restart matching.
13. The SOS text is sent as its own message (Python wrapped it in the OTP template).
14. Registration submit is guarded so it cannot complete twice.

## Known limitations (carried over or new)

* Rate limiter, WebSocket fan-out and the ride-matching loop are in-process. Matching in progress is lost on
  restart, and more than one replica needs a shared pub/sub and limiter.
* Per-ping audit-log writes and unbounded `driver_locations` growth are carried over from Python — add a TTL
  index on `driver_locations.recorded_at` if you don't need long history.
* Cloudinary `private_download_url` usage is ported as-is and looks questionable; the SOS flow texts the
  customer's own phone number (as before).
* Kept on purpose: `went_online_at` set only the first time; no `cancelled_by_role` on driver cancel; webhook
  matches payments only by `gateway_payment_id`.

## Verification status

Lint and the unit/HTTP-shell tests pass. **The code has not been run against a real MongoDB** (no database
could be started in the build sandbox), and the Cloudinary, FCM, SMTP, SMS and Razorpay paths are untested.
Run the integration tests and a manual ride flow before relying on it.
