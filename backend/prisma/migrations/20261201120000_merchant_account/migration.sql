-- Vente de tickets en ligne (Mobile Money) : entitlement par tier + compte marchand du tenant.
ALTER TABLE "SubscriptionTier" ADD COLUMN "onlineTicketSales" BOOLEAN NOT NULL DEFAULT false;

-- Activée d'office sur la formule Entreprise (cf. prisma/seed.ts).
UPDATE "SubscriptionTier" SET "onlineTicketSales" = true WHERE "key" = 'entreprise';

CREATE TYPE "MerchantProvider" AS ENUM ('JEKO');

CREATE TABLE "MerchantAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "provider" "MerchantProvider" NOT NULL,
    "storeId" TEXT NOT NULL,
    "credEncrypted" TEXT NOT NULL,
    "webhookToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MerchantAccount_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MerchantAccount_tenantId_key" ON "MerchantAccount"("tenantId");
CREATE UNIQUE INDEX "MerchantAccount_webhookToken_key" ON "MerchantAccount"("webhookToken");

ALTER TABLE "MerchantAccount" ADD CONSTRAINT "MerchantAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
