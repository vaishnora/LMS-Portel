# Vaishnora API

## Local setup

1. Copy `.env.example` to `.env` and configure both PostgreSQL URLs. `DATABASE_URL` is for pooled API traffic; `DIRECT_DATABASE_URL` is for migrations.
2. From the repository root run `npm install`.
3. Generate Prisma Client: `npm run db:generate`.
4. Review schema changes, then create/apply migrations with `npm run db:migrate:dev -- --name <migration-name>`. The local foundation migration is already applied to the separate `vaishnora` database.
5. Set `BOOTSTRAP_ADMIN_EMAIL` and a temporary password with at least 16 characters in the local environment. Run `npm run bootstrap:admin` once.
6. Start both apps with `npm run dev`.

## Razorpay payment links

Add the Razorpay Key ID and Key Secret to `backend/.env`. In the Razorpay dashboard, configure a webhook for `POST https://<your-public-domain>/api/v1/webhooks/razorpay`, subscribe to `payment_link.paid`, and copy its webhook secret into `RAZORPAY_WEBHOOK_SECRET`. Keep all three values private. Payment links cannot be created until these values are configured and a course is published. The payment page creates 14-day, full-payment INR links and tracks confirmation from the signed webhook. On verified payment, the LMS creates the student account, course access, and payment record together. The student appears in Students with a randomly generated, undisclosed password; use **Manage → Reset password** to create and share their temporary sign-in password.

The bootstrap command is one-time and refuses to create another Admin after one exists. There is no public registration endpoint. Login uses Argon2id hashes, opaque server-side sessions, HttpOnly cookies, CSRF checks and a PostgreSQL-backed attempt limiter. Course content has no automatic expiry. Student course access is time-limited per assignment; expiry creates a persistent whole-account lock tied to that assignment. Course material uploads are private files under the local Vaishnora app-data directory by default, limited to 250 MB and an allowlist of media/document types. For multiple API instances, configure private shared object storage as described below. Keep the database connection pool limit appropriate for the total number of running instances.

### Shared course material storage (S3-compatible)

Local disk is the development default. To run multiple API instances, use a private S3-compatible bucket such as Cloudflare R2. R2 supports the S3 API and AWS SDK; create a token limited to read/write access for only the Vaishnora bucket. Do not enable public bucket access.

Set `COURSE_STORAGE_MODE="s3"`, `OBJECT_STORAGE_ENDPOINT`, `OBJECT_STORAGE_REGION="auto"`, `OBJECT_STORAGE_BUCKET`, `OBJECT_STORAGE_ACCESS_KEY_ID`, and `OBJECT_STORAGE_SECRET_ACCESS_KEY` in `backend/.env` or the hosted secret manager. The application keeps its existing authenticated download endpoint, streams files from the private bucket, and supports byte ranges for video playback.

Production startup refuses local course storage so a new instance cannot appear healthy while its local disk is missing other instances' files. The readiness endpoint also checks the configured bucket (and creates one harmless private readiness marker on first check) along with PostgreSQL, returning `503` if either dependency is unavailable. Startup logs report the selected storage mode and database pool limit without logging credentials.

Before switching running API instances to S3 mode, keep `COURSE_FILE_STORAGE_DIR` pointed at the current local course-material directory, configure the object storage credentials, and run `npm run migrate:course-materials` with `COURSE_STORAGE_MODE=s3`. The migration copies every database-referenced file, checks the local size against database metadata, verifies each remote object size, and keeps all local copies. It can be run again safely. Back up the database and check the command summary before switching API instances to S3 mode. In S3 mode, `npm run backup` downloads all referenced private objects and archives them alongside the PostgreSQL dump.

### Student AI Tutor

The Student portal includes an AI Tutor for questions, lesson summaries, and practice prompts. Add `GEMINI_API_KEY` to `backend/.env` to enable it; `GEMINI_TUTOR_MODEL` defaults to `gemini-3.8-flash`. Keep the key on the backend only. The tutor checks the student's active course assignment and retrieves text from published lesson notes and text-based PDF materials attached to lessons in that course. It returns lesson references and allows up to 12 requests per student per 15 minutes. Gemini interactions are sent with `store: false`; the local audit log stores usage counts and lengths, not the student's prompt or generated answer.

The Admin **Reports → AI Tutor** view aggregates Gemini input/output tokens by day, model and tutor mode. It does not retain questions or answers. To show estimated USD cost, set `GEMINI_INPUT_PRICE_USD_PER_MILLION` and `GEMINI_OUTPUT_PRICE_USD_PER_MILLION` to the current rates for the institute's Gemini plan/model. Leave either blank to show token counts only; estimates use provider-reported usage and configured rates, not a billing statement.

Retrieval currently uses PostgreSQL full-text search over lesson notes and extracted PDF text. New PDF uploads are parsed on the backend and saved in the database; the AI extraction limit is 30 MB, 150 pages, and 120,000 characters per PDF. Scanned PDFs have no OCR and therefore won't provide tutor context. Videos, thumbnails, DOCX, and PPTX files are not parsed. Semantic/vector retrieval is not enabled on the current PostgreSQL installation. Apply the `ai_tutor_search_index` and `material_pdf_ai_text` migrations before enabling this feature in another environment. Review provider settings and privacy terms before using real student information.

Production Admin sign-in is rejected until the Admin account has MFA enabled. Do not use real institute data until off-site backups/PITR and a restore procedure are configured.

### Admin authenticator setup

Admin accounts can enroll a TOTP authenticator from **Settings → Multi-factor authentication**. Generate a stable encryption key with `openssl rand -base64 32` and set it as `ADMIN_MFA_ENCRYPTION_KEY` in `backend/.env`; use a secrets manager for hosted environments, and keep the same key across restarts because it encrypts stored authenticator secrets. Sign in in the local development environment, complete the admin password change, set the key, enroll an authenticator, and save the one-time recovery codes before deploying. Production admin sign-in requires MFA enrollment. Sign-in codes follow RFC 6238; recovery codes are single use and stored as hashes. Rotating recovery codes requires the current password and authenticator code. If the authenticator device is lost, an unused recovery code plus the current password can reset enrollment; set up the new authenticator in that same session before signing out.

## Local backup and recovery

Run `npm run backup` from the project root (or `npm run backup` in this workspace) after configuring `DIRECT_DATABASE_URL` in `backend/.env`. PostgreSQL 18 client tools (`pg_dump`, `pg_restore`) are required. By default, protected dumps and course-material archives are written to `~/Library/Application Support/Vaishnora/backups`; in S3 mode, all database-referenced bucket objects are downloaded into the archive first. Each backup has a JSON manifest with SHA-256 hashes and artifact names; dump and archive files are staged and validated before final filenames are committed. Old files are removed after 30 days. Override with `VAISHNORA_BACKUP_DIR`, `VAISHNORA_BACKUP_RETENTION_DAYS`, and `COURSE_FILE_STORAGE_DIR`. The command validates each dump with `pg_restore --list` and the materials archive with `tar -tzf` before reporting success.

To recover, restore a dump into an empty recovery database with `pg_restore --no-owner --no-privileges --dbname='<recovery connection URL>' '<backup.dump>'`, then extract the matching course-material archive into the configured storage directory. Verify the recovered app against that database and media before switching production traffic. The local script is not a scheduled, encrypted, or off-site backup service and does not provide point-in-time recovery; set up independent off-site retention and rehearse a restore before storing real institute data.
