# MikroLan – Claude Code Project Guide

## Project Overview

**MikroLan** is a commercial multi-tenant SaaS for onboarding and managing MikroTik routers (hotspot/FAI), with automatic mobile money billing (SasPay: Wave/Orange Money, activation by signed webhook), an admin back-office, and RouterOS remote provisioning.

- **Backend:** NestJS + Fastify + Prisma + PostgreSQL — `backend/`
- **Mobile:** Expo / React Native — `mobile/` (client app + SUPER_ADMIN back-office screens)
- **Web:** Next.js 15 operator console — `web/` (`mikrolan-web`, deployed to console.mikrolan.net)
- **Deploy:** GitHub Actions CI (`.github/workflows/ci.yml`) → SSH deploy to VPS, systemd service `mikrolan-api`

**Scope: `backend/`, `mobile/` and `web/`.** The `mikroserver/` submodule is a separate, unrelated fork — never read, explore, or modify it without explicit user permission.

`_legacy/` contains the original Python/FastAPI prototype (main.py, models.py, onboarding.py, routeros_api.py, etc.) and early design docs — superseded by `backend/`, kept for reference only, not deployed anywhere.

## RÈGLE FONDAMENTALE — Clean room (APK concurrents)

Rien qui sort de l'APK d'un concurrent ne franchit la porte de ce repo.

- jadx et Claude servent à **comprendre** (logique métier, trous produit, architecture) — jamais à **extraire**.
- Aucune classe, string, drawable, layout, ni morceau de logique copié-collé-adapté ne doit entrer dans `D:\dev\mikrolan2`.
- Test avant chaque commit : « Ce code aurait-il pu exister si je n'avais jamais ouvert leur APK ? »
  - Oui (rôle SELLER codé depuis nos specs, SasPay, alerte WireGuard) → propriété MikroLan.
  - Non (constante, message d'erreur, fonction trop ressemblante) → réécrire de zéro, avec notre propre structure.
- Audit, benchmark, quick wins : documentables librement. À l'implémentation, on code depuis la **spec**, jamais depuis leurs fichiers.

## Repository Structure

```
.
├── backend/           # NestJS API (source of truth, deployed to VPS)
├── mobile/             # Expo app (client + SUPER_ADMIN admin screens)
├── web/                # Next.js 15 operator console (console.mikrolan.net)
├── mikroserver/        # unrelated submodule — DO NOT TOUCH without explicit permission
├── _legacy/            # archived Python/FastAPI prototype + old docs
├── README.md
└── .github/workflows/ci.yml
```

## Backend (`backend/`)

- NestJS modules under `src/modules/`: `auth`, `admin`, `subscriptions`, `remote-access`, `notifications`, `mail`, `health`, etc.
- Prisma schema: `backend/prisma/schema.prisma` — `Tenant`, `User` (roles incl. `SUPER_ADMIN`), `Subscription`, `SubscriptionTier`, `Invoice`, `PaymentProof`, `PlatformConfig` (key/value app config).
- Payment flow (SasPay, automatic): the client pays through SasPay checkout → SasPay posts a signed event to the public `POST /payments/saspay/...` webhook (HMAC, anti-replay ±5 min) → `SaspayService` atomically activates Invoice/Subscription/Tenant. **There is no manual validation**: `POST /subscriptions/upload-proof` returns 410 (`MANUAL_PAYMENT_PROOF_DISABLED`) and the mobile manual-payment screens were removed. Wave/Orange numbers in `PlatformConfig` are a fallback display only (admin Config, labelled « paiement manuel désactivé »).
- Global guards: JWT + `RolesGuard` (`@Roles(UserRole.SUPER_ADMIN)` etc.), Zod validation at every controller boundary, global rate limiting (`ThrottlerModule`), Helmet, CORS restricted via `CORS_ORIGINS`.
- RouterOS credentials stored AES-256-GCM encrypted (`Tenant.credEncrypted`).
- Tests: `npm test` (unit, `*.spec.ts`), `npm run test:e2e` (testcontainers, `test/jest-e2e.json`) — **CI runs both** unit and e2e suites (`ci.yml`).

## Mobile (`mobile/`)

- Client app + admin back-office (`app/admin.tsx`) in one Expo app, gated by role.
- Payment screen `app/payment.tsx` reads `GET /subscriptions/payment-info` (Wave/Orange Money numbers configured by SUPER_ADMIN via `PlatformConfig`).
- Sentry + `ErrorBoundary` per screen; Android release keystore at `mobile/android/app/mikrolan-release.keystore` — **gitignored, NOT committed** (passwords in `mobile/android/keystore.properties`, also gitignored). Losing it breaks over-install updates.
- **Protected native files** (LAN access to MikroTik routers — never touch without explicit consent, see `mobile/CLAUDE.md` for the full list and why): `LanBinderModule.kt`, `MainApplication.kt`, `MainActivity.kt`, `AndroidManifest.xml`, `network_security_config.xml`.

## Web (`web/`)

- Next.js 15 (App Router) operator/SUPER_ADMIN console at `console.mikrolan.net`; talks to the same `backend/` API.
- Scripts: `dev`, `build`, `start`, `lint`, `type-check`. Tailwind + PostCSS.
- Consumes the analytics / accounting / forecast / vault endpoints (the mobile `api.ts` wrappers for these were removed as dead — web is their only client).

## Development Notes

- All RouterOS operations must be idempotent (check-then-create).
- Failure handling is per-router/per-tenant; one failure doesn't cascade.
- Read a file before modifying it. Understand existing code before suggesting changes.

## Known Gaps (as of last audit)

- [x] ~~No CGU / privacy policy~~ — added at `/api/legal/terms` and `/api/legal/privacy` (PR #19).
- [x] ~~CI never runs `test:e2e`~~ — CI runs e2e tests (auth, payments, revenue, analytics, forecast).
- [x] ~~Revenue-critical path has no unit tests~~ — `upload-proof.spec.ts` and push notification assertions added (PR #17).
- [x] ~~Postgres backup strategy not documented~~ — nightly local dumps (cron → root wrapper `backend/deploy/backup/mikrolan-postgres-backup.sh`), off-site copy to `s3://mikrolan-backups` and restore test documented in `backend/deploy/backup/README.md` (the wrapper must be installed on the VPS by hand; check `s3=OK` in `/var/log/mikrolan-backup.log`).
- [ ] No i18n — all UI strings hardcoded in French.
- [x] ~~`mail.service.ts` no-ops if `SMTP_HOST` unset~~ — confirmed SMTP configured in prod (Brevo).
