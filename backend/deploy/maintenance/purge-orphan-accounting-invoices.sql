-- Purge one-shot des factures orphelines laissées par l'ancien endpoint
-- POST /accounting/invoices/generate (supprimé). Ces lignes :
--   status = PENDING, tierId IS NULL, idempotencyKey LIKE 'inv-%'
-- n'ont jamais été ni une facture d'abonnement (tierId null), ni payées,
-- ni affichées. Elles polluaient l'activation d'abonnement (corrigé #258)
-- et les métriques (PENDING jamais purgé, expiresAt null).
--
-- MODE D'EMPLOI (prod, à exécuter À LA MAIN par l'opérateur) :
--   1. Faire un dump d'abord (recette backup existante).
--   2. ÉTAPE 1 (dry-run) : lancer le SELECT, noter le compte.
--   3. ÉTAPE 2 : lancer le bloc transactionnel, vérifier le nombre
--      supprimé == compte du dry-run, puis COMMIT (ou ROLLBACK si doute).
--
-- Critère volontairement STRICT (3 conditions) pour ne jamais toucher une
-- facture d'abonnement ou SasPay.
--
-- Si le DELETE échoue sur une contrainte FK (PaymentProof / PaymentIntent),
-- c'est que la ligne n'est PAS orpheline (elle a eu un paiement) : la
-- transaction est annulée sans dégât — investiguer ce cas isolé à la main.

-- ───────────────────────── ÉTAPE 1 : DRY-RUN (lecture seule) ─────────────────────────
SELECT count(*)                         AS orphelines,
       coalesce(sum("amount"), 0)       AS montant_total_xof,
       min("createdAt")                 AS plus_ancienne,
       max("createdAt")                 AS plus_recente
FROM "Invoice"
WHERE "status" = 'PENDING'
  AND "tierId" IS NULL
  AND "idempotencyKey" LIKE 'inv-%';

-- ───────────────────────── ÉTAPE 2 : PURGE (transaction) ─────────────────────────
-- Décommenter et exécuter d'un bloc. Sauvegarde dans une table d'archive
-- avant suppression (réversible tant que la table d'archive existe).
--
-- BEGIN;
--
-- CREATE TABLE IF NOT EXISTS "Invoice_orphan_archive_20261206" (LIKE "Invoice" INCLUDING ALL);
--
-- INSERT INTO "Invoice_orphan_archive_20261206"
-- SELECT * FROM "Invoice"
-- WHERE "status" = 'PENDING'
--   AND "tierId" IS NULL
--   AND "idempotencyKey" LIKE 'inv-%';
--
-- DELETE FROM "Invoice"
-- WHERE "status" = 'PENDING'
--   AND "tierId" IS NULL
--   AND "idempotencyKey" LIKE 'inv-%';
--
-- -- Vérifier : le nombre supprimé doit == le compte du dry-run.
-- COMMIT;
