-- Quota DATA partagé au niveau d'un lien RADIUS. Ajout additif, colonne
-- nullable : NULL = illimité (comportement historique inchangé pour les liens
-- existants). Le quota effectif d'un voucher reste min(quota voucher/plan, ce
-- quota partagé), la conso partagée étant la somme des octets de TOUS les
-- vouchers du lien.
ALTER TABLE "RouterLink" ADD COLUMN "linkQuotaBytes" BIGINT;
