-- Suppression planifiée réversible (grace period) d'un compte client.
-- Migration additive (colonnes nullables + index) : rollback trivial.

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN "purgeScheduledAt" TIMESTAMP(3);
ALTER TABLE "Tenant" ADD COLUMN "purgeScheduledByTenantId" TEXT;

-- CreateIndex
CREATE INDEX "Tenant_purgeScheduledAt_idx" ON "Tenant"("purgeScheduledAt");
