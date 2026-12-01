-- CreateEnum
CREATE TYPE "EnrollmentOrderStatus" AS ENUM ('OPEN', 'PAID', 'EXPIRED', 'CANCELLED');

-- CreateTable
CREATE TABLE "enrollment_orders" (
    "id" UUID NOT NULL,
    "reference_id" VARCHAR(40) NOT NULL,
    "full_name" VARCHAR(160) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "phone" VARCHAR(32),
    "course_id" UUID NOT NULL,
    "duration_months" INTEGER NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'INR',
    "status" "EnrollmentOrderStatus" NOT NULL DEFAULT 'OPEN',
    "payment_link_id" VARCHAR(80),
    "payment_url" VARCHAR(512),
    "razorpay_payment_id" VARCHAR(80),
    "expires_at" TIMESTAMPTZ(3),
    "paid_at" TIMESTAMPTZ(3),
    "created_by_admin_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "enrollment_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "razorpay_webhook_events" (
    "id" VARCHAR(100) NOT NULL,
    "event" VARCHAR(80) NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "razorpay_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "enrollment_orders_reference_id_key" ON "enrollment_orders"("reference_id");

-- CreateIndex
CREATE UNIQUE INDEX "enrollment_orders_payment_link_id_key" ON "enrollment_orders"("payment_link_id");

-- CreateIndex
CREATE INDEX "enrollment_orders_status_created_at_idx" ON "enrollment_orders"("status", "created_at");

-- CreateIndex
CREATE INDEX "enrollment_orders_email_created_at_idx" ON "enrollment_orders"("email", "created_at");

-- AddForeignKey
ALTER TABLE "enrollment_orders" ADD CONSTRAINT "enrollment_orders_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollment_orders" ADD CONSTRAINT "enrollment_orders_created_by_admin_id_fkey" FOREIGN KEY ("created_by_admin_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
