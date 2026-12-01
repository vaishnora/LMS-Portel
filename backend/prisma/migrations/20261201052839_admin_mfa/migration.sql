-- AlterTable
ALTER TABLE "users" ADD COLUMN     "mfa_secret_encrypted" VARCHAR(512);

-- CreateTable
CREATE TABLE "admin_mfa_recovery_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_mfa_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_mfa_challenges" (
    "id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "user_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_mfa_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "admin_mfa_recovery_codes_token_hash_key" ON "admin_mfa_recovery_codes"("token_hash");

-- CreateIndex
CREATE INDEX "admin_mfa_recovery_codes_user_id_used_at_idx" ON "admin_mfa_recovery_codes"("user_id", "used_at");

-- CreateIndex
CREATE UNIQUE INDEX "admin_mfa_challenges_token_hash_key" ON "admin_mfa_challenges"("token_hash");

-- CreateIndex
CREATE INDEX "admin_mfa_challenges_user_id_expires_at_idx" ON "admin_mfa_challenges"("user_id", "expires_at");

-- CreateIndex
CREATE INDEX "admin_mfa_challenges_expires_at_idx" ON "admin_mfa_challenges"("expires_at");

-- AddForeignKey
ALTER TABLE "admin_mfa_recovery_codes" ADD CONSTRAINT "admin_mfa_recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_mfa_challenges" ADD CONSTRAINT "admin_mfa_challenges_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
