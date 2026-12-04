ALTER TABLE "assessments"
  ADD COLUMN "seb_required" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "seb_browser_exam_keys_encrypted" TEXT,
  ADD COLUMN "seb_browser_exam_keys_iv" VARCHAR(24),
  ADD COLUMN "seb_browser_exam_keys_auth_tag" VARCHAR(32),
  ADD COLUMN "seb_browser_exam_key_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "seb_config_storage_key" VARCHAR(255),
  ADD COLUMN "seb_config_original_name" VARCHAR(255),
  ADD COLUMN "seb_config_size_bytes" BIGINT;

CREATE UNIQUE INDEX "assessments_seb_config_storage_key_key" ON "assessments"("seb_config_storage_key");
