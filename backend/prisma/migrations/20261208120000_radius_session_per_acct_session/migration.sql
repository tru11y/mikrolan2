-- Unicité de session PAR Acct-Session-Id : support Plan.sharedUsers > 1.
-- Plusieurs appareils du même voucher sur le même routeur ouvrent des sessions
-- distinctes (Acct-Session-Id différents) → une ligne par session, octets sommés.
-- acctSessionId est toujours renseigné à la création (exigé par l'accounting) ;
-- les éventuelles lignes legacy à NULL restent distinctes (NULLs non égaux).

-- DropIndex
DROP INDEX "Session_voucherId_routerId_key";

-- CreateIndex
CREATE UNIQUE INDEX "Session_voucherId_routerId_acctSessionId_key" ON "Session"("voucherId", "routerId", "acctSessionId");
