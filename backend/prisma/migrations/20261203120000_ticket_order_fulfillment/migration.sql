-- Suivi du paiement et livraison du ticket d'une commande en ligne.
ALTER TABLE "TicketOrder" ADD COLUMN "lastCheckedAt" TIMESTAMP(3);
ALTER TABLE "TicketOrder" ADD COLUMN "fulfillAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TicketOrder" ADD COLUMN "nextFulfillAt" TIMESTAMP(3);
