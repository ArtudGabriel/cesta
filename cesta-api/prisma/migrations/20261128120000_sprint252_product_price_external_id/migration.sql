-- Sprint 252 (ADR 0056) — identidade de produto por fonte.
-- Adapter emite `externalId` (Mercadona product.id, DIA sku, LIDL/Aldi
-- id ou URL canônica). Pré-S252 o mapeamento adapter→DB passava só pelo
-- slug `brand+name`, o que colapsa N variantes com mesmo display_name
-- (auditoria `scripts/audit-identity-collision.mjs`: 268 colisões
-- realizadas Mercadona, N máx 8 em "Refresco Coca-Cola").
--
-- Esta migration é ADITIVA (Boss guard #1): ADD COLUMN + CREATE INDEX.
-- Zero DROP/DELETE/ALTER de colunas existentes. Postgres permite múltiplos
-- NULLs em UNIQUE → crowdsourced (price-correction receipts, futuro)
-- grava `external_id = NULL` sem conflito.
--
-- Rollback (reversível):
--   DROP INDEX "product_prices_supermarket_id_external_id_key";
--   ALTER TABLE "product_prices" DROP COLUMN "external_id";

ALTER TABLE "product_prices" ADD COLUMN "external_id" TEXT;

CREATE UNIQUE INDEX "product_prices_supermarket_id_external_id_key"
  ON "product_prices"("supermarket_id", "external_id");
