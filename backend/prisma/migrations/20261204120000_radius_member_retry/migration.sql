-- Auto-provisioning des membres RADIUS PENDING (routeur revenu en ligne) par le
-- cron de reconciliation. Ajouts additifs, défauts non-nuls : aucune donnée
-- existante cassée.

-- RouterLinkMember : état du backoff de retry. radiusLastAttemptAt = base du
-- backoff exponentiel (NULL = jamais tenté) ; radiusAttempts = tentatives
-- consécutives échouées (reset à la réussite) ; radiusLastErrorCode = dernier
-- code d'erreur (jamais de secret).
ALTER TABLE "RouterLinkMember" ADD COLUMN "radiusLastAttemptAt" TIMESTAMP(3);
ALTER TABLE "RouterLinkMember" ADD COLUMN "radiusAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "RouterLinkMember" ADD COLUMN "radiusLastErrorCode" TEXT;

-- Voucher : index composite pour le reconcile par membre (filtre répété
-- (linkId, routerId)). Aucun index sur linkId n'existait.
-- Idempotent : en prod, créer l'index à la main HORS migration avec
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "Voucher_linkId_routerId_idx"
--     ON "Voucher"("linkId", "routerId");
-- (CONCURRENTLY = pas de verrou écriture ; interdit dans la transaction de migrate deploy).
CREATE INDEX IF NOT EXISTS "Voucher_linkId_routerId_idx" ON "Voucher"("linkId", "routerId");
