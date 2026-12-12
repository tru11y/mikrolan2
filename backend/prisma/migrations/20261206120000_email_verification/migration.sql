-- Vérification d'email (double opt-in) en enforcement SOFT : on ne bloque jamais
-- le login. Ajouts additifs, aucune donnée existante cassée (colonne nullable).

-- User : emailVerifiedAt NULL = non vérifié (tous les comptes existants restent
-- utilisables, simplement marqués non vérifiés).
ALTER TABLE "User" ADD COLUMN "emailVerifiedAt" TIMESTAMP(3);

-- Code de vérification à usage unique, calqué sur PasswordResetCode.
CREATE TABLE "EmailVerificationCode" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "used" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailVerificationCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmailVerificationCode_email_idx" ON "EmailVerificationCode"("email");
