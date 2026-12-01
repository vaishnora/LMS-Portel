# Container deployment

The root `Dockerfile` builds the React frontend and Express API into one Node service. In production the API serves the frontend and `/api/v1` from the same HTTPS origin, so session cookies remain same-origin. PostgreSQL and course-file storage stay external managed services; the container has no persistent local data requirement.

## Build and migrate

Create a production environment file from the documented variable names, keep it out of Git, and populate it with the production host's secrets. Required values include `DATABASE_URL`, `DIRECT_DATABASE_URL`, `FRONTEND_ORIGIN`, `NODE_ENV=production`, `TRUST_PROXY_HOPS`, `DATABASE_POOL_MAX`, `COURSE_STORAGE_MODE=s3`, all required `OBJECT_STORAGE_*` values, and `ADMIN_MFA_ENCRYPTION_KEY`. Configure Razorpay variables when accepting payments. Do not put secrets in frontend variables.

Build and run the migration target as a one-off release step before sending traffic:

```sh
docker build --target migrate -t vaishnora-lms-migrate .
docker run --rm --env-file backend/.env.production vaishnora-lms-migrate
```

For a new database, bootstrap the first Admin once using the migration image, with `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_TEMP_PASSWORD` set in the environment. Production Admin sign-in is blocked until MFA is enrolled, so complete the Admin MFA bootstrap through a controlled, private setup before opening public production sign-in; do not leave a public service running in development mode. Store the one-time recovery codes securely.

```sh
docker run --rm --env-file backend/.env.production --entrypoint npm vaishnora-lms-migrate --workspace @vaishnora/backend run bootstrap:admin
```

Build the runtime image and deploy it through a host that supplies HTTPS, health checks, secret injection, and a managed PostgreSQL/object-storage connection:

```sh
docker build -t vaishnora-lms .
```

The container listens on port `4000`. Configure the host's public origin to the same value as `FRONTEND_ORIGIN`, set `TRUST_PROXY_HOPS` to the actual number of trusted proxies, and wait for `/api/v1/health/ready` to return HTTP 200. The health check fails until PostgreSQL and the private object-storage bucket are both reachable.

For more capacity, run multiple replicas behind the host's load balancer. Keep all replicas on the same PostgreSQL and private bucket, and size `DATABASE_POOL_MAX` so the sum of replica pools stays within the database limit. The expiry/reminder workers use PostgreSQL advisory locks so only one replica runs each sweep at a time.

Docker was not installed in the local workspace during preparation, so the image itself could not be built here. The frontend and backend TypeScript production builds were verified separately.
