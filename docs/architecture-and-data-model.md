# Vaishnora LMS — Architecture and Data Model Proposal

**Status:** Review draft. This is not a production deployment or a database migration.

## 1. Product and engineering constraints

- One institute; two roles only: `ADMIN` and `STUDENT`.
- No public registration. Admin creates student accounts.
- The API is the final authority for identity, role, account status, course access, assessment eligibility, and data ownership.
- Course expiry locks the whole student account, even when another course assignment remains active. Admin can renew or resolve the assignment that caused the lock.
- Payment state is separate from learning access. An unpaid installment does not automatically lock an account.
- Preserve historical assignments, progress, payments, attempts, results, certificates, and audit events.
- Design for an initial planning target of **500 concurrent users**. This is a capacity target to validate against a chosen hosting and database setup, not a guarantee.

## 2. Recommended application architecture

Use a **modular monolith**: one TypeScript Express API, one PostgreSQL database, one React web app, and a worker process in the same codebase for scheduled or slow work. Keep modules separated by business domain; add services only when measured load or team ownership requires them.

```mermaid
flowchart LR
  A[Admin browser] --> TLS[HTTPS edge / load balancer]
  S[Student browser] --> TLS
  TLS --> WEB[React + TypeScript web app]
  WEB --> API[Stateless Express API<br/>REST /api/v1]
  API --> AUTH[Auth, roles and access checks]
  API --> DB[(PostgreSQL<br/>Prisma + connection pool)]
  API --> OBJ[Private object storage<br/>short-lived signed URLs]
  API --> AI[AI module / provider adapter]
  AI --> GEM[Gemini API]
  AI --> VEC[(pgvector course chunks)]
  JOB[Worker process] --> DB
  JOB --> OBJ
  JOB --> MSG[Email / notification provider]
  DB --> BACKUP[Encrypted backups + PITR]
```

### Application boundaries

- `auth`: login, logout, sessions, password changes, first-login password reset, admin MFA.
- `users` and `students`: admin-created accounts, student profile and account status.
- `courses`: courses, modules, lessons and materials.
- `assignments` and `access`: assignment periods, expiry checks, account locks and renewals.
- `progress`: lesson completion and course progress.
- `payments`: plans, installments and payment records/approvals.
- `assessments`: authoring, eligibility, attempts, answers and results.
- `retakes`: student requests and admin decisions.
- `certificates`: course policy, eligibility, issue/revoke and verification.
- `ai`: document ingestion, course-scoped retrieval, conversations and usage limits.
- `notifications`, `reports`, `audit`: operational events, exports and audit history.

Keep the API stateless so multiple instances can run behind a load balancer. Use a shared session store and database connection pool; do not keep sessions or rate-limit counters only in process memory. Use a background worker for expiry reminders, document processing, exports and other slow tasks. Start without a general-purpose cache; add caching after observing a real bottleneck.

## 3. Identity, sessions and authorization

- Store password hashes with Argon2id. Never return password hashes or assessment answer keys from student-facing routes.
- Use opaque, random server-side session tokens. Store only a hash of each token in a shared session table; set browser cookies `HttpOnly`, `Secure` in production, and `SameSite=Lax`.
- Protect cookie-authenticated state-changing requests against CSRF and validate the allowed frontend origin.
- Require authentication and server-side role checks on every protected route. For course content, also verify the student's active assignment, dates, account lock state and ownership.
- Rate-limit login and recovery endpoints using shared state in production. Require admin MFA before production use.
- Disable the user account or invalidate all their sessions when an admin disables access or resets credentials.
- Do not build public student registration endpoints.

## 4. Relational data model

The core model separates identity, course access, payment transactions and assessment history. `isPaid` is not used as an access-control flag.

```mermaid
erDiagram
  USER ||--o| STUDENT_PROFILE : has
  USER ||--o{ SESSION : owns
  USER ||--o{ AUDIT_LOG : acts
  USER ||--o{ COURSE_ASSIGNMENT : receives
  USER ||--o{ COURSE_ASSIGNMENT : assigns
  USER ||--o{ NOTIFICATION : receives
  COURSE ||--o{ COURSE_MODULE : contains
  COURSE_MODULE ||--o{ LESSON : contains
  LESSON ||--o{ LEARNING_MATERIAL : includes
  COURSE ||--o{ COURSE_ASSIGNMENT : assigned_as
  COURSE_ASSIGNMENT ||--o{ ACCESS_EVENT : records
  COURSE_ASSIGNMENT ||--o{ LESSON_PROGRESS : tracks
  USER ||--o{ LESSON_PROGRESS : completes
  COURSE ||--o{ PAYMENT_PLAN : offers
  PAYMENT_PLAN ||--o{ INSTALLMENT : schedules
  COURSE_ASSIGNMENT ||--o| PAYMENT_PLAN : uses
  COURSE_ASSIGNMENT ||--o{ PAYMENT : has
  PAYMENT ||--o| PAYMENT : references
  COURSE ||--o{ ASSESSMENT : contains
  ASSESSMENT ||--o{ QUESTION : defines
  QUESTION ||--o{ QUESTION_OPTION : offers
  USER ||--o{ EXAM_ATTEMPT : takes
  ASSESSMENT ||--o{ EXAM_ATTEMPT : attempted_in
  EXAM_ATTEMPT ||--o{ ATTEMPT_ANSWER : records
  EXAM_ATTEMPT ||--o{ RETAKE_REQUEST : may_request
  USER ||--o{ RETAKE_REQUEST : requests
  USER ||--o{ CERTIFICATE : earns
  COURSE ||--o{ CERTIFICATE : issues_for
  COURSE ||--o{ AI_DOCUMENT : owns
  AI_DOCUMENT ||--o{ AI_DOCUMENT_CHUNK : splits_into
  USER ||--o{ AI_CONVERSATION : owns
  AI_CONVERSATION ||--o{ AI_MESSAGE : contains
```

### Main tables and important constraints

- `users`: id, normalized unique email, unique username where used, password hash, role, account status, must-change-password flag, creator admin, timestamps. Keep only `ADMIN` and `STUDENT` roles.
- `student_profiles`: user id, name and permitted contact/profile fields. No student payment or assessment data embedded in profile JSON.
- `sessions`: token hash, user id, created/last-seen/expiry/revocation timestamps; index by user and expiry.
- `courses`, `course_modules`, `lessons`, `learning_materials`: ordered course tree; publish status and soft archive only where history needs it.
- `course_assignments`: student, course, admin creator, manually selected start date, duration, current expiry, agreed fee, optional payment plan, access state, renewal link and timestamps. Preserve each renewal as a new period linked to the prior period so an old expiry does not silently disappear from history.
- `access_events`: lock, unlock, suspend and renewal reason, actor, related assignment and timestamps. An expiry job creates an account lock event; API middleware also checks expiry so a delayed job cannot leave access open.
- `lesson_progress`: unique student + lesson, completion state and last-accessed time. Derive course/module progress from lesson records so totals cannot drift.
- `payment_plans`, `installments`, `payments`: schedule and actual payment records remain separate. Record approval state, amount, currency, external reference if any, reviewer and timestamps. Payment updates never change access state implicitly.
- `assessments`, `questions`, `question_options`: question correct answers are available only to server-side evaluation. Store duration, passing mark, attempt policy, result visibility and publication state.
- `exam_attempts`, `attempt_answers`: server-owned start/deadline/submit timestamps, attempt number, answers, score and evaluation state. Use transactions and idempotency to prevent duplicate submissions; preserve every attempt.
- `retake_requests`: prior attempt, student reason, pending/approved/rejected decision, reviewer and decision time. An approved request grants the extra attempt explicitly; rejection grants none.
- `certificates`: student, course, eligibility evidence, unique certificate id, issue/revoke timestamps and issuer.
- `ai_documents`, `ai_document_chunks`, `ai_conversations`, `ai_messages`: course-scoped sources and usage. Retrieval always filters by courses the signed-in student may access before sending context to Gemini.
- `notifications`, `audit_logs`: user delivery state and append-only record of sensitive admin, access, payment and assessment actions. Do not store secrets or full payment credentials in audit payloads.

All money amounts use integer minor units plus an explicit ISO currency code. Unique constraints and foreign keys protect identity, progress, installment and certificate relationships. Add indexes for login lookup, active assignments and expiry, student/course ownership, assessment eligibility and report filters.

## 5. Access and expiry rules

1. Assignment start date is selected by Admin. The expiry date is calculated from duration and shown for Admin review/edit before activation.
2. A current assignment reaching expiry locks the student's whole account. This applies even if another course remains active.
3. Keep the assignment that caused the lock visible to Admin, and record a reasoned access event.
4. Admin renewal creates a new access period linked to the previous one, or resolves the lock explicitly. Old periods and progress remain intact.
5. A suspended/revoked assignment does not become a payment rule. Any resolution of an expiry lock is an explicit Admin action and is audited.
6. Every protected request checks account status and relevant assignment on the backend. Frontend route guards only improve navigation and are never security controls.

## 6. REST API conventions

Prefix endpoints with `/api/v1`. Validate every request with Zod and return a consistent error shape (`code`, safe `message`, optional field errors, request id). Never return stack traces or secret values to clients.

Initial route groups:

- `/auth/login`, `/auth/logout`, `/auth/me`, `/auth/change-password`, `/auth/mfa/*`
- `/admin/students`, `/admin/students/:id`, `/admin/students/:id/reset-password`
- `/admin/courses`, `/admin/courses/:id/modules`, `/admin/assignments`, `/admin/access/*`
- `/admin/payments`, `/admin/payments/:id/approve`, `/admin/retake-requests/:id`
- `/admin/assessments`, `/admin/assessments/:id/questions`, `/admin/reports/*`
- `/student/courses`, `/student/lessons/:id/progress`, `/student/assessments/*`, `/student/ai/*`

Route names are a starting point, not a frozen contract. Put authorization in shared middleware and domain services so routes cannot bypass rules.

## 7. Scale, availability and data recovery

- Run multiple stateless API instances behind HTTPS load balancing; keep secrets in the host's secret manager.
- Use a managed PostgreSQL service with connection pooling and point-in-time recovery. Avoid opening one unbounded database connection per app request or app instance.
- Store private PDFs and other large files in object storage; serve them through short-lived signed URLs. Do not stream large videos through Express.
- Use a durable background queue for expiry reminders (7/3/1 days and expiry day), document extraction, reports and email. Make jobs idempotent and retryable.
- Monitor database connections, slow queries, error rates, queue age, storage, backup age and restore outcomes. Add caching only after profiling.
- **Proposed recovery objectives:** RPO up to 5 minutes and RTO up to 1 hour for the database, subject to provider, region, plan and tested restore process. These are targets, not guarantees.
- Enable encrypted automated backups and point-in-time recovery; keep a separate encrypted backup copy with a retention period selected for institute policy. Enable object storage versioning for learning materials and certificates. Keep backup credentials separate from app credentials.
- Before risky migrations, take a restorable snapshot. Practice restoring database and files into an isolated environment; a backup is not proven until restore succeeds.

## 8. Assessment and AI integration boundaries

- The custom assessment API stays inside this backend and shares login, assignment checks and database history. Timer, eligibility, attempts and grading are server-controlled.
- Fetch question answer keys only inside the evaluator. Use a transaction for submit/grade/result creation; reject repeated submissions with an idempotency key and immutable attempt state.
- AI retrieval applies course authorization in the database query before vector similarity ranking. Never retrieve by vector similarity alone. Send only authorized chunks, record source ids and usage, and keep Gemini behind a provider adapter.
- AI-generated official questions remain drafts until an Admin reviews and publishes them.

## 9. Decisions to confirm before implementing the schema

Recommended v1 defaults from the current brief:

1. Plan capacity for 500 concurrent users; confirm whether this is a launch target or a later growth target.
2. Adopt database recovery targets of RPO ≤5 minutes and RTO ≤1 hour if the hosting budget supports them.
3. Record payments manually first; add payment gateway integration only after the institute selects a provider.
4. Store currency per institute/course, with INR as the initial default if this institute collects fees in rupees.
5. Require Admin MFA before production; students change the temporary password at first login.
6. Use course completion plus a passing final assessment as certificate eligibility when certificates are enabled; Admin issues the certificate.

Hosting vendor, data region, email provider, retention duration and exact production budget are intentionally deferred until deployment planning. No provider pricing or permanent-free hosting assumption is included here.

## 10. Implementation sequence after review

1. Confirm the decisions above and the entity relationships.
2. Add Prisma schema and reversible migration plan; review constraints before applying to any database.
3. Configure environment validation, PostgreSQL connection pooling, centralized errors and structured logging.
4. Implement authentication, sessions, CSRF, login throttling, role checks and Admin bootstrap.
5. Implement Admin-created students and audit history; then course/assignment and account expiry rules.
6. Add automated backup/PITR configuration and a documented restore drill before storing real institute data.

No production database, authentication credentials or real student data are connected yet.
