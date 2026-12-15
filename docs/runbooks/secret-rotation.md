# Runbook — Audit & rotation des secrets

> Statut : procédure. Dérivé **du code uniquement** (noms de variables, usages). Aucune
> valeur de secret n'est contenue ici et aucune rotation n'a été effectuée.
> La rotation en prod est une opération **réservée à l'opérateur** (Solqueflo).

## 0. Principes

- Les secrets vivent dans `/opt/mikrolan/backend/.env` (ou `/opt/mikrolan-nest/.env`),
  chargé par systemd (`mikrolan-api.service`) / `docker run --env-file`. Jamais commités.
- Les credentials AWS du backup vivent dans `~/.aws/credentials` (profil `backup`) côté VPS, hors repo.
- Les secrets CI/CD (déploiement SSH) sont des **GitHub Actions secrets**.
- Validation au boot : `backend/src/config/configuration.ts` (`validateEnv`) rejette en prod
  une clé placeholder JWT, un `ROUTER_CRED_KEY` à zéros, un token RADIUS vide, un SMTP/ALERT vide.

---

## 1. Inventaire des secrets

### Secrets applicatifs (`.env` backend)

| Variable | Rôle | Consommé dans | Stockage |
|---|---|---|---|
| `DATABASE_URL` | Connexion Postgres (contient le mot de passe DB) | Prisma (`backend/prisma`, `configuration.ts:11`) | `.env` backend + `.dbpass` VPS |
| `JWT_ACCESS_SECRET` | Signe/vérifie les JWT d'accès (HS256) | `auth/token.service.ts:47`, `configuration.ts:16` | `.env` backend |
| `ROUTER_CRED_KEY` | Clé AES-256-GCM (64 hex) : credentials RouterOS (`Tenant.credEncrypted`) **et** chiffrement des exports RGPD | `common/crypto/crypto.service.ts`, `tenant/rgpd-export-decrypt.ts:24`, `configuration.ts:25` | `.env` backend |
| `SASPAY_API_KEY` | Clé API marchand SasPay (`sk_live_…`), accès total au compte | `payments/saspay/saspay.service.ts`, `configuration.ts:98` | `.env` backend |
| `SASPAY_WEBHOOK_SECRET` | Secret HMAC-SHA256 de vérification des webhooks (partagé avec SasPay) | `payments/saspay/saspay-signature.ts:77`, `configuration.ts:99` | `.env` backend + dashboard SasPay |
| `SMTP_PASS` (`SMTP_USER`/`SMTP_HOST`) | Auth SMTP Brevo (envoi mail/alertes) | `mail` module, `configuration.ts:73-76` | `.env` backend + console Brevo |
| `SENTRY_DSN` | DSN ingestion Sentry (backend) | `backend/src/instrument.ts:5`, `configuration.ts:70` | `.env` backend |
| `EXPO_PUBLIC_SENTRY_DSN` | DSN Sentry mobile (**embarqué dans l'APK** = public par nature) | `mobile/src/lib/sentry.ts:20` | `.env` mobile (build local / CI) |
| `RADIUS_INTERNAL_TOKEN` | Secret partagé `X-Radius-Token` (`/internal/radius/*`), comparé en timingSafeEqual | module `radius`, `configuration.ts:125` | `.env` backend + conf NAS |
| `SEED_SUPERADMIN_PASSWORD` (`_EMAIL`) | Mot de passe du SUPER_ADMIN initial (seed) | `backend/prisma/seed.ts:16` | passé au seed uniquement |
| `GOOGLE_CLIENT_ID` | OAuth Google (public côté client, pas un secret strict) | `configuration.ts:87` | `.env` backend |

> Note : les clés `RELEASES_S3_*` (APK) et les scripts de backup/export RGPD n'utilisent **pas**
> de clé en `.env` : ils s'appuient sur la chaîne de credentials AWS par défaut
> (`~/.aws/credentials`, profil `backup` sur le VPS). Voir « Credentials AWS » ci-dessous.

### Credentials AWS (VPS, hors `.env`)

| Secret | Rôle | Référencé dans | Stockage |
|---|---|---|---|
| AWS Access Key / Secret (profil `backup`) | Upload dumps Postgres + exports RGPD vers `s3://mikrolan-backups`, WAL PITR | `deploy/backup/*.sh`, `release-storage.service` (`AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`) | `~/.aws/credentials` (VPS) |

### Secrets CI/CD (GitHub Actions)

| Secret | Rôle | Référencé dans |
|---|---|---|
| `VPS_SSH_KEY` | Clé privée SSH de déploiement | `.github/workflows/ci.yml`, `deploy-rollback.yml` |
| `VPS_HOST`, `VPS_USER`, `VPS_KNOWN_HOSTS` | Cible/host-key du déploiement | idem |

### Secret obsolète à nettoyer

- `JWT_REFRESH_SECRET` : présent dans `backend/deploy/DEPLOY.md:70` mais **absent du schéma**
  (`configuration.ts`). Les refresh tokens sont désormais opaques (`randomBytes(32)`, hashés
  SHA-256 en base — `token.service.ts:52,67`). Aucune clé de signature refresh n'est lue.
  → Retirer la ligne du runbook de déploiement (pas de valeur à roter).

---

## 2. Procédures de rotation

### DATABASE_URL (mot de passe Postgres)
- **Impact** : toute l'API. **Downtime** : court (redémarrage).
- Ordre : `ALTER ROLE mikrolan WITH PASSWORD …` en base → mettre à jour `.env` + `.dbpass`
  → `systemctl restart mikrolan-api`. Vérifier `/api/health`.
- Pas de zéro-downtime simple (un seul rôle) ; fenêtre de quelques secondes.

### JWT_ACCESS_SECRET
- **Impact** : invalide tous les access tokens en vol (TTL 15 min). Les refresh tokens
  (opaques, en base) **survivent** → les clients se réauthentifient via `/auth/refresh`.
- **Downtime** : aucun fonctionnel. Pic de refresh attendu.
- Ordre : nouvelle valeur (`openssl rand -hex 32`) dans `.env` → restart. Pas de fenêtre
  multi-clés dans le code actuel (une seule `secret`) → rotation = coupure nette des access
  tokens, absorbée par le refresh. Fait de préférence en heure creuse.

### ROUTER_CRED_KEY — ⚠️ ROTATION DÉLICATE
- **Clé AES unique** chiffrant `Tenant.credEncrypted` **et** les exports RGPD (`.json.enc`).
- La changer **casse le déchiffrement de toutes les données existantes** : re-chiffrement obligatoire.
- Procédure (pas de support multi-clés natif dans `CryptoService`) :
  1. Geler les écritures touchant les credentials routeurs.
  2. Script hors-ligne : déchiffrer avec l'ancienne clé → re-chiffrer avec la nouvelle, pour
     chaque `Tenant.credEncrypted` (et ré-émettre les exports RGPD si conservés).
  3. Bascule `ROUTER_CRED_KEY` dans `.env` → restart.
  4. Les anciens `.json.enc` exportés restent déchiffrables uniquement avec l'ancienne clé :
     conserver l'ancienne clé en coffre jusqu'à expiration de la rétention RGPD.
- **Downtime** : fenêtre de maintenance recommandée.

### SASPAY_WEBHOOK_SECRET — ⚠️ COORDINATION FOURNISSEUR
- Secret HMAC **partagé** avec SasPay (dashboard > Webhooks).
- La rotation doit être **coordonnée** : une désynchro = tous les webhooks rejetés
  (`signature_mismatch`), donc activations d'abonnement bloquées.
- Le code ne gère qu'**un** secret → pas de recouvrement in-app. Procédure :
  1. Régénérer côté dashboard SasPay.
  2. Mettre `.env` à jour **au même instant** → restart.
  3. Rejouer/retester un événement webhook de test.
- Faire en heure creuse ; prévoir que SasPay re-livre les webhooks en échec.

### SASPAY_API_KEY
- Clé marchand (`sk_live_…`). **Impact** : paiements sortants/checkout.
- Régénérer dans le dashboard SasPay → `.env` → restart. Révoquer l'ancienne après vérif.

### SMTP_PASS (Brevo)
- **Impact** : envoi mail/alertes (dégradation silencieuse si cassé — `validateEnv` exige
  `SMTP_HOST`/`ALERT_EMAIL` non vides en prod, pas la validité du mot de passe).
- Régénérer la clé SMTP dans Brevo → `.env` → restart → tester un mail d'alerte.
- Zéro-downtime (non critique au runtime).

### SENTRY_DSN / EXPO_PUBLIC_SENTRY_DSN
- **Impact** : télémétrie uniquement. Vide = désactivé.
- Backend : `.env` → restart. Mobile : le DSN est **embarqué dans l'APK** (public), sa
  rotation implique un **nouveau build/release**. Peu sensible (write-only ingestion).

### RADIUS_INTERNAL_TOKEN
- **Impact** : routes internes RADIUS (`/internal/radius/*`). Garde fail-closed si vide.
- Rotation coordonnée avec la conf des NAS/FreeRADIUS : mettre à jour `.env` **et** la conf
  NAS, puis reload FreeRADIUS. Faire sur une fenêtre si RADIUS actif en prod.
- Le CoA (RFC 5176, radclient) ne lit plus de secret global : il signe avec le secret
  **par-routeur** (`Router.radiusSecretEncrypted`). Roter un secret de routeur = re-provisionner
  ce routeur (met à jour clients.d + conf NAS), pas une variable `.env`.

### Credentials AWS (profil `backup`)
- **Impact** : backups Postgres + exports RGPD + WAL PITR vers S3.
- Créer une nouvelle paire IAM (droits `s3:PutObject`/`ListObject` sur `mikrolan-backups`) →
  mettre à jour `~/.aws/credentials` → lancer un backup de test (vérifier `s3=OK` dans
  `/var/log/mikrolan-backup.log`) → désactiver l'ancienne clé IAM.
- Zéro-downtime (hors chemin runtime de l'API).

### VPS_SSH_KEY (GitHub Actions)
- **Impact** : pipeline de déploiement.
- Générer une nouvelle paire → ajouter la clé publique à `authorized_keys` du VPS →
  mettre à jour le secret GitHub → lancer un déploiement de test → retirer l'ancienne clé publique.
- Zéro-downtime (hors runtime).

### SEED_SUPERADMIN_PASSWORD
- N'est utilisé qu'au seed initial. « Rotation » = changement de mot de passe SUPER_ADMIN
  via l'app, pas via la variable.

---

## 3. Secrets potentiellement exposés (historique / fichiers commités)

Scan effectué sur les fichiers suivis **et** l'historique git (`git log --all -S`, patterns
`sk_live`/`sk_test`, `AKIA`, `BEGIN … PRIVATE KEY`, `xkeysib-`, `*_SECRET=`, `*_KEY=`, etc.).
**Aucune valeur n'est recopiée ci-dessous.**

### Fichiers suivis actuels
- Aucun `.env` réel suivi : seuls `backend/.env.example`, `backend/deploy/caddy.env.example`,
  `web/.env.example`. Valeurs placeholder uniquement (`change-me…`, 64 zéros pour
  `ROUTER_CRED_KEY`, champs AWS/OAuth vides).
- `backend/deploy/DEPLOY.md:69,71` : `JWT_ACCESS_SECRET` / `ROUTER_CRED_KEY` = placeholders
  `<openssl …>`, pas de valeur.

### Fuite réelle dans l'historique — ⚠️ à traiter
- **Fichier : `.claude/settings.local.json`** (toujours suivi par git — `git ls-files .claude`).
- L'historique (≈7 commits le modifiant, dont `c2bac52`, `4da72f2`, `0775e35`, `012d1d1`)
  contient une version où une règle Bash embarque un `JWT_ACCESS_SECRET` **de test** (chaîne
  de test, pas une valeur de prod). Le commit `e741dde`/`012d1d1` (« drop leaked creds ») a
  nettoyé le fichier courant, mais les anciennes révisions conservent la valeur.
- Actions recommandées (à valider par l'opérateur — hors périmètre de ce doc) :
  1. `git rm --cached .claude/settings.local.json` + ajout au `.gitignore`.
  2. Comme c'était une valeur de **test**, aucune rotation de secret de prod n'est requise ;
     si par prudence on veut purger l'historique, réécriture (`git filter-repo`) — opération
     destructive, décision opérateur.

### Fuite réelle dans l'historique — `start_backend.sh` (ENCRYPTION_KEY)

- **Fichier : `start_backend.sh`** (racine) — lanceur **dev/WSL du prototype Python legacy**
  (`uvicorn main:app`), **aucun appelant** (`git grep start_backend` = 0) ; la prod NestJS
  lance `node dist/main.js` via systemd avec un `.env` hors repo.
- Ligne 18 : `export ENCRYPTION_KEY="…"` — clé **Fernet du prototype** (`_legacy/python/crypto.py`),
  64 hex, commitée en clair depuis le 2026-06-04 (snapshot « avant destruction VPS »).
  Présente **uniquement** dans ce fichier (scan historique). La ligne 19 est une clé WG **publique**.
- **Distinct de `ROUTER_CRED_KEY`** : le backend NestJS ne lit JAMAIS `ENCRYPTION_KEY`
  (`git grep ENCRYPTION_KEY backend/` = 0). Blast radius prod ≈ **nul** (ne déchiffre que la
  SQLite dev du prototype).
- **PIVOT à vérifier par l'opérateur (prod requise)** : la valeur étant un hex 64 (format valide
  pour `ROUTER_CRED_KEY`), confirmer qu'elle n'a **pas** été réutilisée comme `ROUTER_CRED_KEY`
  dans `/opt/mikrolan2/backend/.env` (`ssh monvps`). Si **identiques** → rotation P0 `ROUTER_CRED_KEY`
  (§2) + re-chiffrement. Si **différentes** → aucune rotation prod requise.
- Actions dépôt (faites) : `git rm --cached start_backend.sh` + ajout au `.gitignore`.
  Purge d'historique (`git filter-repo`) = décision opérateur (réécrit les refs partagés).

### Faux positifs écartés (pas des fuites)
- `AKIATEST…` dans `backend/src/modules/app-releases/release-storage.service.spec.ts:15` :
  valeur de test de spec.
- `sk_live`/`sk_test` : uniquement en doc/commentaires (`saspay-recon.md`).
- `test-secret-…` dans les specs auth.

> Non inspecté : stash `9930be9` contient un APK `_wip/release/mikrolan-1.1.6-vc41.apk`
> (binaire, non analysé — un APK ne devrait pas embarquer de keystore).

---

## 4. Checklist de rotation (par priorité)

1. **[P0] `SASPAY_WEBHOOK_SECRET` + `SASPAY_API_KEY`** — argent ; coordination SasPay obligatoire.
2. **[P0] `ROUTER_CRED_KEY`** — re-chiffrement de toutes les données ; fenêtre de maintenance.
3. **[P0] `DATABASE_URL` (mdp DB)** — si suspicion de fuite ; court downtime.
4. **[P1] AWS (profil `backup`)** — accès aux dumps/exports (données clients).
5. **[P1] `VPS_SSH_KEY`** — accès déploiement/VPS.
6. **[P1] `JWT_ACCESS_SECRET`** — invalide les sessions ; heure creuse.
7. **[P2] `SMTP_PASS`** — mail/alertes.
8. **[P2] `RADIUS_INTERNAL_TOKEN`** — si RADIUS actif (le CoA utilise le secret par-routeur, voir ci-dessus).
9. **[P3] `SENTRY_DSN` / `EXPO_PUBLIC_SENTRY_DSN`** — télémétrie (mobile = rebuild).
10. **[cleanup] Retirer `JWT_REFRESH_SECRET`** de `DEPLOY.md` (secret mort).
