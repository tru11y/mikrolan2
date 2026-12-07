# Exports RGPD de tenant

`RgpdExportService.exportTenant()` écrit un instantané chiffré des données d'un
tenant **avant** sa purge définitive (hard delete). Une fois les lignes
supprimées, ce fichier est la seule trace restante (droit de portabilité/preuve).

## Fichiers produits

Dans `TENANT_EXPORT_DIR` (défaut `./exports`), par export :

- `tenant-<id>-<timestamp>.json.enc` — snapshot JSON chiffré **AES-256-GCM**
  (format `base64(iv).base64(authTag).base64(ciphertext)`), mode `0600`.
- `tenant-<id>-<timestamp>.json.enc.sha256` — sidecar d'intégrité, une ligne
  `<hex>  <basename>` compatible `sha256sum -c`, mode `0600`.

### Contenu du snapshot

tenant, users, subscription, invoices, paymentProofs, routers, remotePeers,
vouchers (compteurs), auditLogs, supportTickets, ticketMessages (texte
uniquement, pas de pièces jointes binaires), notifications, releaseDownloads.

**Jamais inclus** : hash de mot de passe, secret TOTP, refresh tokens,
credentials RouterOS/RADIUS chiffrés (`credEncrypted`).

## Rétention / purge automatique

`RgpdRetentionCron.purgeExpiredExports()` (cron quotidien `15 4 * * *`) supprime
du dossier `TENANT_EXPORT_DIR` chaque export `tenant-*.json.enc` dont la date de
modification dépasse `RGPD_EXPORT_RETENTION_DAYS` jours (défaut `30`), ainsi que
son sidecar `.sha256`. Minimisation / limitation de conservation RGPD. Chaque
exécution logue le nombre de fichiers supprimés et les octets libérés. Les
erreurs sont gérées fichier par fichier et n'interrompent pas la purge.

## Clé de chiffrement

La clé est `ROUTER_CRED_KEY` (64 caractères hex = 32 octets), lue via
`CryptoService`.

> **AVERTISSEMENT — rotation de `ROUTER_CRED_KEY`**
> Ne jamais roter `ROUTER_CRED_KEY` sans d'abord **déchiffrer puis rechiffrer**
> les exports existants. Avec une nouvelle clé, les `.json.enc` déjà écrits
> deviennent définitivement illisibles.

## Relecture d'un export

```bash
ROUTER_CRED_KEY=<clef hex> npm run rgpd:decrypt -- ./exports/tenant-<id>-<ts>.json.enc
```

La commande vérifie d'abord le sidecar `.sha256` (échec si l'empreinte ne
correspond pas), déchiffre, et écrit le JSON en clair sur stdout. Tout échec
(fichier manquant, `ROUTER_CRED_KEY` absente, checksum invalide) retourne un
code de sortie non nul et un message sur stderr.
