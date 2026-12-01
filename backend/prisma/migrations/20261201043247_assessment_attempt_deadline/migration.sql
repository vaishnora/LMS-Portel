-- AlterTable
ALTER TABLE "assessment_attempts" ADD COLUMN     "deadline_at" TIMESTAMPTZ(3),
ADD COLUMN     "timed_out" BOOLEAN NOT NULL DEFAULT false;
