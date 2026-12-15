-- Rapprochement de caisse vendeur — docs/CAISSE_RAPPROCHEMENT.md
-- Strictement additif : deux tables, un type, deux colonnes NULL sur "Voucher"
-- (ADD COLUMN sans DEFAULT ni NOT NULL => pas de réécriture de table, pas de
-- verrou long sur la table la plus volumineuse du schéma).
-- AUCUN backfill de "seq" : inventer un ordre pour une liasse déjà imprimée
-- imputerait les tickets au mauvais vendeur. Les lots antérieurs restent à
-- seq = NULL et ne sont pas découpables (confiage global uniquement).

CREATE TYPE "CashRemittanceStatus" AS ENUM ('RECORDED', 'CANCELLED');

ALTER TABLE "Voucher" ADD COLUMN "seq" INTEGER;
ALTER TABLE "Voucher" ADD COLUMN "handoutId" TEXT;

CREATE TABLE "VendorTicketHandout" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "routerId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "seqFrom" INTEGER,
    "seqTo" INTEGER,
    "codeFrom" TEXT,
    "codeTo" TEXT,
    "handedById" TEXT NOT NULL,
    "handedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "returnedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VendorTicketHandout_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CashRemittance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "routerId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "amountXof" INTEGER NOT NULL,
    "expectedXof" INTEGER NOT NULL,
    "adjustmentXof" INTEGER NOT NULL DEFAULT 0,
    "adjustmentNote" TEXT,
    "estimatedCount" INTEGER NOT NULL DEFAULT 0,
    "ticketCount" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "status" "CashRemittanceStatus" NOT NULL DEFAULT 'RECORDED',
    "recordedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CashRemittance_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Voucher_batchId_seq_idx" ON "Voucher"("batchId", "seq");
CREATE INDEX "Voucher_handoutId_idx" ON "Voucher"("handoutId");

CREATE INDEX "VendorTicketHandout_tenantId_idx" ON "VendorTicketHandout"("tenantId");
CREATE INDEX "VendorTicketHandout_tenantId_vendorId_handedAt_idx" ON "VendorTicketHandout"("tenantId", "vendorId", "handedAt");
CREATE INDEX "VendorTicketHandout_tenantId_vendorId_returnedAt_idx" ON "VendorTicketHandout"("tenantId", "vendorId", "returnedAt");
CREATE INDEX "VendorTicketHandout_batchId_idx" ON "VendorTicketHandout"("batchId");
CREATE INDEX "VendorTicketHandout_routerId_idx" ON "VendorTicketHandout"("routerId");
CREATE INDEX "VendorTicketHandout_handedById_idx" ON "VendorTicketHandout"("handedById");

CREATE INDEX "CashRemittance_tenantId_idx" ON "CashRemittance"("tenantId");
CREATE INDEX "CashRemittance_tenantId_vendorId_periodEnd_idx" ON "CashRemittance"("tenantId", "vendorId", "periodEnd");
CREATE INDEX "CashRemittance_routerId_idx" ON "CashRemittance"("routerId");
CREATE INDEX "CashRemittance_recordedById_idx" ON "CashRemittance"("recordedById");
CREATE UNIQUE INDEX "CashRemittance_tenantId_vendorId_routerId_periodEnd_key" ON "CashRemittance"("tenantId", "vendorId", "routerId", "periodEnd");

ALTER TABLE "Voucher" ADD CONSTRAINT "Voucher_handoutId_fkey" FOREIGN KEY ("handoutId") REFERENCES "VendorTicketHandout"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "VendorTicketHandout" ADD CONSTRAINT "VendorTicketHandout_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VendorTicketHandout" ADD CONSTRAINT "VendorTicketHandout_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "VoucherBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VendorTicketHandout" ADD CONSTRAINT "VendorTicketHandout_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VendorTicketHandout" ADD CONSTRAINT "VendorTicketHandout_routerId_fkey" FOREIGN KEY ("routerId") REFERENCES "Router"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VendorTicketHandout" ADD CONSTRAINT "VendorTicketHandout_handedById_fkey" FOREIGN KEY ("handedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CashRemittance" ADD CONSTRAINT "CashRemittance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CashRemittance" ADD CONSTRAINT "CashRemittance_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CashRemittance" ADD CONSTRAINT "CashRemittance_routerId_fkey" FOREIGN KEY ("routerId") REFERENCES "Router"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CashRemittance" ADD CONSTRAINT "CashRemittance_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
