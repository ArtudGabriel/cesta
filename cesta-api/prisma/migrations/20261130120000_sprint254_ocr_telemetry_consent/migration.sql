-- Sprint 254 (ADR 0057) — OCR.space fallback telemetria + GDPR consent.
--
-- Migration ADITIVA (Boss guard #1): ADD COLUMN apenas, zero DROP/ALTER
-- de colunas existentes. Users pré-S254 ficam com ocr_consent_granted_at
-- NULL (bloqueia upload /gastos até consentir); receipts existentes
-- ficam com ocr_provider NULL, fallback_reason NULL, user_corrected_*
-- false, needs_review false (default).
--
-- Rollback:
--   ALTER TABLE "receipts"
--     DROP COLUMN "ocr_provider",
--     DROP COLUMN "fallback_reason",
--     DROP COLUMN "user_corrected_total",
--     DROP COLUMN "user_corrected_date",
--     DROP COLUMN "needs_review";
--   ALTER TABLE "users" DROP COLUMN "ocr_consent_granted_at";

ALTER TABLE "receipts" ADD COLUMN "ocr_provider" TEXT;
ALTER TABLE "receipts" ADD COLUMN "fallback_reason" TEXT;
ALTER TABLE "receipts" ADD COLUMN "user_corrected_total" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "receipts" ADD COLUMN "user_corrected_date" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "receipts" ADD COLUMN "needs_review" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "users" ADD COLUMN "ocr_consent_granted_at" TIMESTAMP(3);

CREATE INDEX "receipts_needs_review_idx" ON "receipts"("needs_review");
