-- Attestation de régularité recueillie à l'inscription et à chaque ré-acceptation des CGU :
-- l'utilisateur déclare détenir les autorisations exigées par la réglementation de son pays
-- d'exploitation. Horodatée et versionnée comme les autres consentements. Ajout additif.

ALTER TABLE "User" ADD COLUMN "regulatoryAttestedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "regulatoryAttestationVersion" TEXT;
