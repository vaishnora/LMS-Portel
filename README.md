# Vaishnora LMS

Responsive institute LMS for Admin and Student roles. There is no public student registration; Admin creates student accounts and manages course access.

## Architecture review

Read [`docs/architecture-and-data-model.md`](docs/architecture-and-data-model.md) for the reviewed design proposal and data relationships.

## Production deployment

Use [`docs/container-deployment.md`](docs/container-deployment.md) to build and deploy the single-origin frontend/API container. Track external launch requirements in [`docs/live-launch-checklist.md`](docs/live-launch-checklist.md).

## Apps

- `frontend/`: React + TypeScript + Vite, role-aware Admin and Student portals.
- `backend/`: Express + TypeScript REST API, Prisma 7, PostgreSQL, cookie sessions, CSRF checks, role checks and audit logging.
- `backend/prisma/migrations/`: checked-in PostgreSQL migrations for the LMS schema and search indexes.

The current workflows cover student accounts and access, course/module/lesson content, private learning materials, Razorpay payment links, assessments and retakes, certificates, in-app notifications, reports, Admin MFA, backups, and a course-scoped Gemini AI Tutor. The Student portal enforces access expiry on the backend.

## Start locally

1. Copy `backend/.env.example` to `backend/.env`. Set `DATABASE_URL` and `DIRECT_DATABASE_URL` to the PostgreSQL database; use the direct URL for Prisma migrations.
2. From the project root, run `npm install` and `npm run db:generate`.
3. Apply the checked-in migrations with `npm run db:migrate:deploy`.
4. Set `BOOTSTRAP_ADMIN_EMAIL` and a one-time `BOOTSTRAP_ADMIN_TEMP_PASSWORD` (at least 16 characters), then run `npm run bootstrap:admin` once.
5. Start the API and frontend with `npm run dev`. Open `http://127.0.0.1:5173`.

For local development, course files use a private folder under the user's application-support directory. Razorpay and Gemini stay disabled until their server-side environment variables are configured. Before production, set `ADMIN_MFA_ENCRYPTION_KEY`, enroll Admin MFA, configure Razorpay/Gemini as needed, configure private S3-compatible course storage, and set up encrypted off-site backups/PITR with a rehearsed restore procedure. Production startup rejects local course storage. Never put secrets in frontend files or Git.

## Local database backup

Configure `DIRECT_DATABASE_URL` in `backend/.env`, install PostgreSQL 18 client tools so `pg_dump` and `pg_restore` are on `PATH`, then run `npm run backup`. The command writes a custom-format dump to `~/Library/Application Support/Vaishnora/backups` with owner-only permissions, checks that the dump can be listed by `pg_restore`, validates the course-material archive, and writes a JSON manifest with SHA-256 hashes for each completed artifact. Artifacts are staged and renamed into place only after validation. It prunes Vaishnora backups after 30 days. Set `VAISHNORA_BACKUP_DIR`, `VAISHNORA_BACKUP_RETENTION_DAYS`, or `COURSE_FILE_STORAGE_DIR` to customize those locations and retention.

To restore, create an empty recovery database first, then run `pg_restore --no-owner --no-privileges --dbname='<recovery connection URL>' '<backup.dump>'`. Restore the matching `-course-materials.tar.gz` into the configured course-material directory. Do not restore over the active database until the recovered database and files have been checked. This local backup is a recovery aid; it does not provide off-site copies, encryption at rest, scheduled execution, or point-in-time recovery. Configure a separate encrypted off-site backup and rehearse restoration before using real institute data.

### Schedule a daily backup on this Mac

The LaunchAgent template at `ops/launchd/com.vaishnora.daily-backup.plist.template` runs at 2:00 AM local time. To install it for the current user, replace the two path markers with this project's absolute folder and your log folder, then load it:

```sh
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/Vaishnora"
sed \
  -e 's|__VAISHNORA_PROJECT_DIR__|/Users/bhukyakairam/Desktop/Desktop - Bhukya’s MacBook Air/projects/startup/Vaishnora|g' \
  -e 's|__VAISHNORA_LOG_DIR__|/Users/bhukyakairam/Library/Logs/Vaishnora|g' \
  ops/launchd/com.vaishnora.daily-backup.plist.template \
  > "$HOME/Library/LaunchAgents/com.vaishnora.daily-backup.plist"
plutil -lint "$HOME/Library/LaunchAgents/com.vaishnora.daily-backup.plist"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.vaishnora.daily-backup.plist"
```

Check `~/Library/Logs/Vaishnora/backup.log` and `backup-error.log` after the first scheduled run. To disable it, run `launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.vaishnora.daily-backup.plist"` and remove that plist. The Mac must be powered on and the user logged in; the LaunchAgent runs under that user account.
# LMS-Portel
