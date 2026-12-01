-- CreateIndex
CREATE INDEX "course_assignments_access_status_expires_at_idx" ON "course_assignments"("access_status", "expires_at");
