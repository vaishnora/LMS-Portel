# Vaishnora LMS live launch checklist

This checklist separates code readiness from external services that must be configured before real students and payments are used.

## Current workspace audit

- Admin and Student portals are implemented; frontend and backend production builds pass.
- The backend already requires shared S3-compatible file storage in production and supports readiness checks for PostgreSQL and object storage.
- Admin MFA is enforced for production sign-in. An MFA encryption key is present in the local environment, but production MFA enrollment has not been confirmed.
- PostgreSQL migrations are checked in, but the local PostgreSQL service was not responding during this audit, so migration status could not be confirmed.
- The local environment does not have Razorpay credentials or shared object-storage settings. AI Tutor is optional and has no Gemini key configured.
- A single-origin Docker deployment image and instructions are prepared. Docker is not installed in this local workspace, and this project folder has no Git repository or deployed host yet. The current `.env` is ignored by Git; never copy its secret values into source control or the frontend.

## Required before production

1. **Choose hosting and a domain.** Use a region appropriate for the institute and students. Provision HTTPS for the web app and API; set the exact public web origin in `FRONTEND_ORIGIN` and the correct proxy hop count in `TRUST_PROXY_HOPS`.
2. **Create production PostgreSQL.** Use a managed PostgreSQL service with automated encrypted backups and point-in-time recovery. Put the pooled URL in `DATABASE_URL`, the direct migration URL in `DIRECT_DATABASE_URL`, and size `DATABASE_POOL_MAX` against the provider's connection limit and number of API instances.
3. **Create private shared course storage.** Configure an S3-compatible bucket with public access disabled and least-privilege credentials. Set `COURSE_STORAGE_MODE=s3` and all `OBJECT_STORAGE_*` values. If local course materials already exist, back up first and run the documented `migrate:course-materials` command before switching traffic.
4. **Configure production secrets.** Set `NODE_ENV=production`, a strong secret-managed `ADMIN_MFA_ENCRYPTION_KEY`, and all database/storage values in the host's secret manager. Do not reuse development credentials or put secrets in `VITE_*` variables.
5. **Deploy schema and app.** Deploy the checked-in database migrations against the new production database, then deploy the API and frontend. Confirm `/api/v1/health/ready` returns HTTP 200 before sending traffic.
6. **Set up Razorpay.** Add live Key ID and Key Secret to the backend secret manager. Register `POST https://<api-domain>/api/v1/webhooks/razorpay`, subscribe to `payment_link.paid`, and configure the webhook secret. First verify the whole payment-to-student flow with Razorpay test mode.
7. **Enable Admin MFA before production sign-in.** Confirm the initial Admin account has MFA enrolled before opening the production sign-in to users, and store recovery codes securely. A new database needs a controlled first-Admin bootstrap/enrollment path; do not leave a public service running in development mode.
8. **Set up independent backups and recovery.** Keep encrypted off-site database and course-file backups with retention. Restore a recent backup into a separate recovery environment and verify login, courses, and media before launch.
9. **Complete release checks.** Verify Admin and Student login, role separation, suspended/expired access, course/video/PDF delivery, payment webhook idempotency, student creation and password reset, mobile layouts, and sign-out/session expiry. Run these checks in staging using test data before using real student data.
10. **Operate it safely.** Enable uptime/error alerts for API readiness, database, storage and webhook failures; set a support contact and incident/recovery procedure. Publish the institute's privacy, terms, and payment/refund information before collecting student data or money.

## Not configured from this workspace

Hosting account/region, DNS/domain, production database, object-storage bucket, Razorpay live keys/webhook, off-site backup destination, and institute policy text require the institute owner to provision or supply them. Gemini AI Tutor is optional; leave it disabled until a Gemini key and privacy review are ready.
