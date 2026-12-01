-- CreateEnum
CREATE TYPE "RetakeRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "assessments" ADD COLUMN     "attempt_limit" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "retake_requests" (
    "id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "student_user_id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "failed_attempt_id" UUID NOT NULL,
    "status" "RetakeRequestStatus" NOT NULL DEFAULT 'PENDING',
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMPTZ(3),
    "reviewed_by_admin_id" UUID,
    "review_note" VARCHAR(500),

    CONSTRAINT "retake_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "retake_requests_failed_attempt_id_key" ON "retake_requests"("failed_attempt_id");

-- CreateIndex
CREATE INDEX "retake_requests_status_requested_at_idx" ON "retake_requests"("status", "requested_at");

-- CreateIndex
CREATE INDEX "retake_requests_student_user_id_assessment_id_assignment_id_idx" ON "retake_requests"("student_user_id", "assessment_id", "assignment_id", "status");

-- AddForeignKey
ALTER TABLE "retake_requests" ADD CONSTRAINT "retake_requests_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retake_requests" ADD CONSTRAINT "retake_requests_student_user_id_fkey" FOREIGN KEY ("student_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retake_requests" ADD CONSTRAINT "retake_requests_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "course_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retake_requests" ADD CONSTRAINT "retake_requests_failed_attempt_id_fkey" FOREIGN KEY ("failed_attempt_id") REFERENCES "assessment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retake_requests" ADD CONSTRAINT "retake_requests_reviewed_by_admin_id_fkey" FOREIGN KEY ("reviewed_by_admin_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
