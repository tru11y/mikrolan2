# MikroLan

SaaS multi-tenant pour provisionner et gérer des routeurs MikroTik (hotspot / FAI), avec tickets, forfaits et paiement Mobile Money.

## Structure

| Dossier | Contenu |
|---------|---------|
| `backend/` | API NestJS, Prisma, PostgreSQL, Redis |
| `web/` | Console opérateur Next.js 15 |
| `mobile/` | Application Expo / React Native |
| `docs/` | Documentation et runbooks d'exploitation |
| `_legacy/` | Ancien prototype FastAPI, non déployé |

## Développement

Prérequis : Node.js 22, Docker.

### API

```bash
cd backend
docker compose -f docker-compose.dev.yml up -d
cp .env.example .env   # à compléter
npm ci
npx prisma migrate dev
npm run dev            # http://localhost:3001/api
```

### Console web

```bash
cd web
cp .env.example .env.local   # NEXT_PUBLIC_API_BASE_URL=http://localhost:3001/api
npm ci
npm run dev                  # http://localhost:3100
```

### Mobile

```bash
cd mobile
npm ci
npm run android
```

## Vérifications

| Dossier | Commandes |
|---------|-----------|
| `backend/` | `npm run lint`, `npm run type-check`, `npm test`, `npm run test:e2e` (Docker requis) |
| `web/` | `npm run lint`, `npm run type-check`, `npm run build` |
| `mobile/` | `npm run lint`, `npm run type-check`, `npm test` |

## Déploiement

GitHub Actions (`.github/workflows/ci.yml`) teste puis déploie sur le VPS. Voir [docs/runbooks/deploy-artifact.md](docs/runbooks/deploy-artifact.md).
