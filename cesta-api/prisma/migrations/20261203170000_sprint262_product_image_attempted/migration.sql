-- Sprint 262 (ADR 0069) — backfill scan starvation fix.
--
-- Produtos cujo download falha hoje ficam no topo da fila noite
-- após noite: scanAndBackfill ordena por sourceImageUrl non-null +
-- createdAt ASC, sem rastreio de tentativas. Resultado prod:
-- scanned=100 uploaded=46 errored=54, 8817 produtos com
-- sourceImageUrl nunca drenam.
--
-- Fix: colunas pra rastrear tentativa + fail count + razão. Repo
-- prioriza imageAttemptedAt NULLS FIRST + failCount ASC; exclui
-- failCount >= 5 (backoff). Service grava stamp + reason no finally.
--
-- Rollback (reversível):
--   ALTER TABLE "products"
--     DROP COLUMN "image_attempted_at",
--     DROP COLUMN "image_fail_count",
--     DROP COLUMN "image_last_error";

ALTER TABLE "products"
  ADD COLUMN "image_attempted_at" TIMESTAMP(3),
  ADD COLUMN "image_fail_count"   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "image_last_error"   TEXT;

-- Índice para fast candidate scan (image_url IS NULL + ORDER BY).
CREATE INDEX "products_image_attempted_at_idx"
  ON "products" ("image_attempted_at");
