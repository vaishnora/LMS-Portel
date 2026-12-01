ALTER TYPE "EnrollmentOrderStatus" ADD VALUE 'COMPLETED';

ALTER TABLE "enrollment_orders"
ADD COLUMN "activated_at" TIMESTAMPTZ(3),
ADD COLUMN "student_user_id" UUID,
ADD COLUMN "assignment_id" UUID;

ALTER TABLE "enrollment_orders"
ADD CONSTRAINT "enrollment_orders_student_user_id_fkey"
FOREIGN KEY ("student_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "enrollment_orders"
ADD CONSTRAINT "enrollment_orders_assignment_id_fkey"
FOREIGN KEY ("assignment_id") REFERENCES "course_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
