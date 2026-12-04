CREATE TABLE "certificate_templates" (
    "id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "storage_key" VARCHAR(255) NOT NULL,
    "original_name" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(100) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "uploaded_by_admin_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "certificate_templates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "certificate_templates_course_id_key" ON "certificate_templates"("course_id");
CREATE UNIQUE INDEX "certificate_templates_storage_key_key" ON "certificate_templates"("storage_key");

ALTER TABLE "certificate_templates" ADD CONSTRAINT "certificate_templates_course_id_fkey"
FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "certificate_templates" ADD CONSTRAINT "certificate_templates_uploaded_by_admin_id_fkey"
FOREIGN KEY ("uploaded_by_admin_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
