-- Clé d'idempotence : une remise retapée après un timeout réseau ne doit pas
-- créer un second reçu sur la même période.
ALTER TABLE "CashRemittance" ADD COLUMN "clientRequestId" TEXT;

-- Partiel : plusieurs remises sans clé restent possibles (clients anciens),
-- mais deux remises portant la même clé sont impossibles.
CREATE UNIQUE INDEX "CashRemittance_tenantId_vendorId_clientRequestId_key"
  ON "CashRemittance" ("tenantId", "vendorId", "clientRequestId");

-- La période se mesure par vendeur, pas par couple (vendeur, routeur) : un
-- vendeur réaffecté garde une seule caisse, et sa dette ne se scinde pas.
DROP INDEX IF EXISTS "CashRemittance_tenantId_vendorId_routerId_periodEnd_key";
CREATE UNIQUE INDEX "CashRemittance_tenantId_vendorId_periodEnd_key"
  ON "CashRemittance" ("tenantId", "vendorId", "periodEnd");
