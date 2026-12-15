-- Changement d'adresse e-mail self-serve / admin. Code lié à l'utilisateur et à
-- l'adresse candidate ; envoyé uniquement à la nouvelle adresse. Ajout additif.

CREATE TABLE "EmailChangeCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "newEmail" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "used" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailChangeCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailChangeCode_userId_idx" ON "EmailChangeCode"("userId");

-- AddForeignKey
ALTER TABLE "EmailChangeCode" ADD CONSTRAINT "EmailChangeCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
