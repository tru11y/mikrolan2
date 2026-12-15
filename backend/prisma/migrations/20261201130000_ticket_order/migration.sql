-- Vente de tickets en ligne : portail public par routeur, forfaits vendables, commandes.
ALTER TABLE "Router" ADD COLUMN "portalToken" TEXT;
CREATE UNIQUE INDEX "Router_portalToken_key" ON "Router"("portalToken");

ALTER TABLE "Plan" ADD COLUMN "publicSaleEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TYPE "TicketOrderStatus" AS ENUM ('PENDING', 'PAID', 'FULFILLED', 'FAILED', 'EXPIRED');

CREATE TABLE "TicketOrder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "routerId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "amountXof" INTEGER NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "publicToken" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "providerPaymentId" TEXT,
    "paymentUrl" TEXT,
    "status" "TicketOrderStatus" NOT NULL DEFAULT 'PENDING',
    "voucherId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "fulfilledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketOrder_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TicketOrder_publicToken_key" ON "TicketOrder"("publicToken");
CREATE UNIQUE INDEX "TicketOrder_providerPaymentId_key" ON "TicketOrder"("providerPaymentId");
CREATE UNIQUE INDEX "TicketOrder_voucherId_key" ON "TicketOrder"("voucherId");
CREATE UNIQUE INDEX "TicketOrder_routerId_idempotencyKey_key" ON "TicketOrder"("routerId", "idempotencyKey");
CREATE INDEX "TicketOrder_tenantId_status_createdAt_idx" ON "TicketOrder"("tenantId", "status", "createdAt");
CREATE INDEX "TicketOrder_routerId_idx" ON "TicketOrder"("routerId");
CREATE INDEX "TicketOrder_planId_idx" ON "TicketOrder"("planId");
CREATE INDEX "TicketOrder_status_expiresAt_idx" ON "TicketOrder"("status", "expiresAt");

ALTER TABLE "TicketOrder" ADD CONSTRAINT "TicketOrder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TicketOrder" ADD CONSTRAINT "TicketOrder_routerId_fkey" FOREIGN KEY ("routerId") REFERENCES "Router"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TicketOrder" ADD CONSTRAINT "TicketOrder_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
