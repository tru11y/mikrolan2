# MikroLan — Site vitrine public · Design (Phase 1)

> **Statut : DESIGN VALIDÉ — IMPLÉMENTÉ.** Ce document est la trace du design retenu.
> Branche `feat/landing-public`, worktree `D:\dev\mikrolan2-landing`.
>
> **Décisions du fondateur qui ont changé le périmètre après la phase 1 :**
> - **Aucun prix n'est affiché** (arbitrage A1). La section Tarifs est **supprimée**, ainsi que tous
>   les placeholders `{{PRIX_*}}` et `{{ROUTEURS_*}}`. Elle est remplacée par une section « Parler à
>   l'équipe » qui annonce l'essai de 7 jours et la gratuité de la gestion locale, **sans montant**
>   et **sans jamais parler de devis**.
> - **Pas de site Next.js séparé** (arbitrage A2). La vitrine est la **page publique existante**,
>   transformée en place : `backend/src/modules/app-releases/public-download.page.ts` et son
>   contrôleur, servis à la racine `mikrolan.net/` via `backend/deploy/Caddyfile.download`
>   (Caddyfile **non modifié**, aucune nouvelle route, aucun second domaine).
> - **Silence public sur le paiement en ligne** : une seule ligne, `Paiement en ligne — bientôt
>   disponible.`, badge `BIENTÔT`, dans la liste du pilier « Vendre ». Rien d'autre, nulle part.
> - Ton **A**, métadonnées lues depuis la base, placeholders visuels aux dimensions figées, aucun
>   analytics, règle « SHA-256 vide → bloc non rendu ».
>
> **Périmètre de fichiers réel : `backend/src/modules/app-releases/**` et ce fichier. Rien d'autre.**
> Les sections 2 à 5 ci-dessous restent la référence du design ; §3.5 (Tarifs) est annulée.

---

## 0. Ce qui existe déjà (lu dans le repo — à arbitrer AVANT de coder)

Il y a **déjà une page publique en production** et elle occupe la racine `mikrolan.net` :

| Élément | Où | Ce que ça fait |
|---|---|---|
| Page de téléchargement HTML | `backend/src/modules/app-releases/public-download.page.ts` (112 l.) | Hero + 4 features + 5 étapes d'installation + tarifs + CTA WhatsApp. HTML inline, zéro JS, zéro ressource externe, CSP `default-src 'none'`. |
| Routage | `backend/src/modules/app-releases/public-download.controller.ts` | `GET /api/download`, `/download/apk` (302 → URL signée courte durée), `/download/conditions`, `/download/confidentialite`, `/download/acces-distant` |
| Vhost | `backend/deploy/Caddyfile.download` | `mikrolan.net` → `/` et `/apk` et `/download/*` ; **tout le reste répond 404** |
| Doc | `backend/deploy/DOWNLOAD.md` | Recette DNS Route 53 + vérifs curl |

**Conséquences structurantes :**

1. La vitrine statique **ne peut pas** générer l'URL de l'APK : celle-ci est une URL signée de courte durée produite à chaque clic par le backend. Le bouton « Télécharger » du site **doit** pointer vers `/apk` (ou `https://mikrolan.net/apk`), jamais vers un fichier en dur.
2. Version / taille / date de publication sont dynamiques côté backend. Sur un site statique, deux options : (a) écrire les valeurs en dur au build et les rafraîchir à chaque release, (b) les laisser hors du site et déléguer au bouton. → **arbitrage A4**.
3. Les textes légaux existent déjà (`backend/src/modules/legal/legal.content.ts` : CGU, confidentialité, autorisation d'accès distant). Le pied de page du site **lie** ces pages, il ne les réécrit pas.
4. Le vhost actuel 404 sur tout le reste : publier une vitrine à la racine demande de **modifier `Caddyfile.download`** — qui est hors de mon périmètre (`backend/deploy/`). Je livrerai le bloc Caddy **en annexe texte dans `site/DEPLOY.md`**, à appliquer par toi ou par l'agent infra.

Charte réutilisée : **exactement** les tokens de `web/tailwind.config.ts` et `web/src/app/globals.css` (console `console.mikrolan.net`). Le site ressemblera au produit, pas à une plaquette générique.

---

## 1. Parti pris visuel

**« Infrastructure d'opérateur, pas bricolage. »**

Le marché local est saturé de pages WhatsApp-first, fond blanc, captures d'écran compressées, prix cachés. On prend l'exact opposé :

- **Sombre, dense, technique** — la même peau que la console. Le visiteur voit le produit avant d'avoir cliqué.
- **Sobriété assumée** — pas de dégradés arc-en-ciel, pas d'illustrations 3D stock, pas de carrousel de témoignages inventés. Un seul accent violet `#7c5cff`, utilisé avec parcimonie (CTA, badges, chiffres-clés, filets).
- **Preuve avant promesse** — chaque pilier produit est adossé à un mécanisme nommé (RADIUS, WireGuard, CoA, tunnel WSS 443). On ne dit pas « puissant », on dit « serveur RADIUS centralisé, accounting et CoA ».
- **Transparence comme arme** — prix publics, SHA-256 affichés, version et taille du fichier, avertissement Play Protect expliqué honnêtement. Tout ce que la concurrence cache, on l'affiche. C'est gratuit et c'est le différenciant le plus crédible.
- **Mobile-first réel** — la cible lit sur un Android d'entrée de gamme, souvent en 3G. Budget : **< 150 ko** de JS, zéro police web (police système), images AVIF/WebP avec `width`/`height`, aucune requête vers un domaine tiers.
- **Zéro attaque nominative.** Aucun concurrent cité. Le contraste se fait par ce qu'on montre, pas par ce qu'on dénigre.

**Anti-patterns interdits sur ce site :** compteurs inventés (« 1 000+ routeurs »), logos clients fictifs, faux avis, badge « n°1 », bandeau de cookies alors qu'on ne pose aucun cookie.

### 1.1 Politique de vocabulaire (contrainte ferme, s'applique à tout le texte du site)

**La promesse porte sur l'outil d'administration, jamais sur l'activité commerciale du client.** MikroLan vend un logiciel de gestion de routeurs ; il ne vend pas une activité, ni une connexion, ni une promesse de revenu.

| Interdit — n'apparaît nulle part sur le site | À écrire à la place |
|---|---|
| « wifi zone », « zone wifi » | `hotspot Wi-Fi`, `réseau Wi-Fi` |
| « opérateur wifi zone » | `exploitant de hotspot`, `gestionnaire de réseau` |
| « vendre du wifi » | `gérer l'accès Wi-Fi`, `administrer un hotspot` |
| « revendre la connexion » | `gérer l'accès Wi-Fi` |
| « gagner de l'argent avec son wifi » | *(aucun équivalent — l'argument n'est pas utilisé)* |

Précisions d'application :

- « Vendre » reste employé **uniquement** pour les **tickets** (`vente de tickets`, `comptes vendeurs`, `rapport de ventes`) : c'est une fonction du logiciel, pas la promesse faite au visiteur. Le pilier 1 garde donc son nom, `Vendre`.
- « revendre » n'apparaît qu'au sujet d'un **ticket déjà consommé** (anti-fraude), jamais au sujet d'une connexion.
- Toujours écrire **Wi-Fi** (majuscule, trait d'union), jamais « wifi » ni « WIFI ».
- Aucune formule de promesse de revenu, de rentabilité ou de « business » — ni dans le texte, ni dans les balises meta, ni dans l'image Open Graph.

Le texte du §5 respecte déjà cette politique ; elle vaut aussi pour toute future modification.

---

## 2. Tokens de design

Hérités de `web/tailwind.config.ts` **sans modification** (colonne « source »), plus quelques ajouts réservés au marketing.

### 2.1 Couleurs

| Token | Hex | Source | Usage sur le site |
|---|---|---|---|
| `bg` | `#0b0b10` | console | Fond de page |
| `surface` | `#15151d` | console | Cartes |
| `surface2` | `#1d1d28` | console | Champs, cartes imbriquées, lignes de tableau alternées |
| `border` | `#2a2a38` | console | Bordures 1px, séparateurs |
| `primary` | `#7c5cff` | console | CTA primaire, accents, badges, chiffres-clés |
| `primary-dim` | `#5b43c4` | console | Hover du CTA |
| `success` | `#22c55e` | console | Coches de features, « inclus », état sain |
| `warning` | `#f59e0b` | console | Encart Play Protect |
| `danger` | `#ef4444` | console | Section « Le problème » (icônes de douleur) |
| `muted` | `#8a8a9a` | console | Texte secondaire, légendes, meta |
| `fg` | `#f2f2f7` | console | Texte principal |
| `whatsapp` | `#128c7e` | page download existante | CTA WhatsApp uniquement |

**Ajouts marketing (nouveaux, `site/` seulement) :**

| Token | Valeur | Usage |
|---|---|---|
| `glow` | `radial-gradient(60% 60% at 50% 0%, rgba(124,92,255,.18), transparent)` | Halo unique derrière le hero. **Une seule occurrence sur tout le site.** |
| `hairline` | `rgba(255,255,255,.06)` | Filet de séparation entre sections |

### 2.2 Typographie

Police système (`ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`) — identique à `globals.css`. **Aucune police web** : zéro requête, zéro FOUT, zéro Go gaspillé en 3G.

| Rôle | Taille | Graisse | Interligne | Notes |
|---|---|---|---|---|
| `display` (H1 hero) | `clamp(2rem, 7vw, 3.5rem)` | 800 | 1.1 | `text-balance`, `letter-spacing: -0.02em` |
| `h2` (titre de section) | `clamp(1.5rem, 4vw, 2.25rem)` | 700 | 1.2 | |
| `h3` (titre de carte) | `1.125rem` | 600 | 1.3 | |
| `lead` (chapô) | `clamp(1rem, 2.5vw, 1.25rem)` | 400 | 1.6 | couleur `muted` clair (`#c3c7dc`) |
| `body` | `1rem` | 400 | 1.6 | `fg` |
| `small` / meta | `0.875rem` | 400 | 1.5 | `muted` |
| `mono` | `0.8125rem` | 400 | 1.5 | `ui-monospace, SFMono-Regular, Consolas, monospace` — SHA-256, versions, RouterOS |
| `overline` | `0.75rem` | 700 | 1 | `letter-spacing: .12em`, majuscules, `primary` |

### 2.3 Espacements

Échelle Tailwind par défaut. Rythme vertical :

- Padding de section : `py-16` (mobile) → `py-24` (≥ md) → `py-32` (≥ lg) pour hero et tarifs seulement.
- Largeur de contenu : `max-w-6xl` (1152 px) centré, `px-5` mobile / `px-8` desktop.
- Colonne de texte seule (FAQ, problème) : `max-w-3xl`.
- Gouttière de grille : `gap-4` mobile, `gap-6` desktop.
- Interligne de bloc : titre → chapô `mt-4` ; chapô → contenu `mt-10`.

### 2.4 Rayons, bordures, ombres

| Token | Valeur | Usage |
|---|---|---|
| `rounded-xl` | `1rem` | Boutons, champs, badges larges |
| `rounded-2xl` | `1.25rem` | Cartes (identique console) |
| `rounded-full` | — | Pastilles d'étapes, badges |
| Bordure | `1px solid border` | Toute carte. **Jamais de carte sans bordure** — c'est la signature de la console. |
| Ombre | `0 8px 28px rgba(124,92,255,.30)` | **CTA primaire du hero uniquement.** Aucune autre ombre sur le site. |

### 2.5 Mouvement

- Transitions : `150ms ease-out` sur couleur/fond/bordure uniquement.
- Apparition au scroll : **non**. (Coût JS + mauvais sur Android lent + pénalise CLS.)
- `@media (prefers-reduced-motion: reduce)` → toute transition à `0ms`.

### 2.6 Accessibilité (contraintes dures)

- Contraste ≥ 4.5:1 pour tout texte. `muted #8a8a9a` sur `bg #0b0b10` = 5.9:1 ✓. `primary #7c5cff` sur `bg` = 5.1:1 ✓ (mais **jamais** `primary` en texte sur `surface2`).
- `focus-visible` : `outline: 3px solid #fff; outline-offset: 3px` (repris de la page download existante).
- Un seul `<h1>`. Hiérarchie `h2`/`h3` stricte. Chaque `<section>` porte `aria-labelledby`.
- Cibles tactiles ≥ 44×44 px.
- Pas d'information portée par la couleur seule (les coches vertes ont une icône, pas juste une teinte).

---

## 3. Wireframes textuels

Notation : `[ ]` = bloc, `─` = séparateur, `▸` = CTA.

### 3.0 En-tête (sticky, 64 px)

```
┌──────────────────────────────────────────────────────────────┐
│ ◠ MikroLan      Fonctions  Technique  Tarifs  FAQ   ▸ Télécharger │
└──────────────────────────────────────────────────────────────┘
```

- Logo = SVG inline (arcs Wi-Fi + point), **repris du repo** : identique à `web/src/app/login/page.tsx` et `public-download.page.ts`. Stroke `primary`.
- Fond `bg/80` + `backdrop-blur` + `border-b border-hairline`, apparaît au scroll > 80 px (CSS pur, pas de JS : `position: sticky` + bordure permanente — on ne fait **pas** de header qui change au scroll, ça coûte un listener).
- Mobile : logo à gauche, `▸ Télécharger` à droite. **Pas de menu burger** — les ancres sont dans le pied de page, le nav desktop disparaît simplement. Moins de JS, moins de bugs.
- Lien discret `Connexion →` vers `https://console.mikrolan.net` à droite du CTA (desktop seulement).

### 3.1 Hero

```
          ╭ halo violet (une seule fois sur le site) ╮
┌──────────────────────────────────────────────────────────────┐
│  OVERLINE : PLATEFORME DE GESTION DE HOTSPOTS MIKROTIK        │
│                                                               │
│  H1  Pilotez vos hotspots MikroTik                            │
│      comme un opérateur.                                      │
│                                                               │
│  LEAD Vendez vos tickets, surveillez vos routeurs et          │
│       coupez la fraude — depuis votre téléphone, où que       │
│       vous soyez. Même derrière un NAT d'opérateur.           │
│                                                               │
│  ▸ Télécharger pour Android      ▸ Parler à l'équipe          │
│  meta : Version {{APK_VERSION}} · {{APK_TAILLE}} · Android 8+ │
│                                                               │
│  ── bandeau de preuve (4 items, mono, muted) ──               │
│  RADIUS centralisé · Tunnel WireGuard · RouterOS 6 & 7 ·      │
│  Essai 7 jours                                                │
│                                                               │
│  ┌───────────────── capture app ─────────────────┐            │
│  │  {{CAPTURE_APP_ACCUEIL}}  (mockup téléphone)  │            │
│  └────────────────────────────────────────────────┘           │
└──────────────────────────────────────────────────────────────┘
```

- Deux colonnes ≥ lg (texte 55 % / capture 45 %), empilé en mobile avec la capture **sous** les CTA.
- CTA primaire = `bg-primary` + ombre ; CTA secondaire = `variant ghost` de la console (`bg-surface2 border-border`).
- La capture est un `<img>` avec `width`/`height` explicites (CLS = 0) et `priority`. **Placeholder à fournir** (voir §7).

### 3.2 Le problème

```
── hairline ──
┌──────────────────────────────────────────────────────────────┐
│  H2  Gérer un hotspot à l'aveugle, ça coûte cher.             │
│  LEAD (max-w-3xl)                                             │
│                                                               │
│  ┌────────────┐ ┌────────────┐ ┌────────────┐                 │
│  │ ◉ danger   │ │ ◉ danger   │ │ ◉ danger   │                 │
│  │ Vous ne    │ │ Le vendeur │ │ Un routeur │                 │
│  │ savez pas  │ │ vend à     │ │ ne répond  │                 │
│  │ ce qui est │ │ côté       │ │ plus : il  │                 │
│  │ vendu      │ │            │ │ faut y     │                 │
│  │            │ │            │ │ aller      │                 │
│  └────────────┘ └────────────┘ └────────────┘                 │
│                                                               │
│  ┌─── encart bascule ───────────────────────────────────┐     │
│  │ Avec MikroLan : chaque ticket est tracé, chaque      │     │
│  │ vendeur est responsable, chaque routeur est          │     │
│  │ joignable à distance. ▸ Voir comment                 │     │
│  └──────────────────────────────────────────────────────┘     │
└──────────────────────────────────────────────────────────────┘
```

- 3 cartes, grille `1 / 3` (mobile / ≥ md). Icône en pastille `bg-danger/15 text-danger`.
- L'encart de bascule utilise `border-l-2 border-primary` (repris du `.note` de la page download).

### 3.3 Fonctionnalités — 4 piliers

```
── hairline ──
┌──────────────────────────────────────────────────────────────┐
│  OVERLINE  LA PLATEFORME                                      │
│  H2  Quatre choses à faire. Un seul outil.                    │
│                                                               │
│  ┌─────────── Pilier 1 : VENDRE ────────────────────────┐     │
│  │ ◉ primary   Vendre                                   │     │
│  │ Tickets, impression, vendeurs                        │     │
│  │ ─────────────────────────────────────                │     │
│  │ ✓ Génération de tickets illimitée (lots, durées,     │     │
│  │   quotas de données)                                 │     │
│  │ ✓ Impression A4 jusqu'à 50 tickets par page,         │     │
│  │   avec ou sans QR code                               │     │
│  │ ✓ Paiement en ligne — bientôt disponible.            │     │
│  │   [badge: BIENTÔT]  (formulation unique, ne pas      │     │
│  │   étoffer : aucun prestataire, aucun opérateur,      │     │
│  │   aucun moyen de paiement, aucun parcours d'achat)   │     │
│  │ ✓ Comptes vendeurs avec leur propre périmètre        │     │
│  │ ✓ Page de connexion hotspot personnalisable —        │     │
│  │   5 modèles, publiés sur le routeur depuis l'app     │     │
│  └──────────────────────────────────────────────────────┘     │
│  ┌─── Pilier 2 : CONTRÔLER ─────────────────────────────┐     │
│  │ ✓ Vérificateurs de tickets : votre agent scanne, le  │     │
│  │   ticket est validé, le vendeur ne peut plus         │     │
│  │   revendre à côté                                    │     │
│  │ ✓ Rapport de ventes par routeur, par vendeur,        │     │
│  │   par jour                                           │     │
│  │ ✓ Caisse et revenu du jour en temps réel            │     │
│  │ ✓ Journal d'événements horodaté : qui a fait quoi    │     │
│  │ ✓ Confidentialité des revenus : masquez les montants │     │
│  │   d'un geste quand on regarde votre écran            │     │
│  └──────────────────────────────────────────────────────┘     │
│  ┌─── Pilier 3 : SUPERVISER ────────────────────────────┐     │
│  │ ✓ Sessions actives, charge CPU, mémoire, uptime —    │     │
│  │   sans ouvrir WinBox                                 │     │
│  │ ✓ Diagnostic automatique du routeur, avec correction │     │
│  │   guidée des erreurs de configuration                │     │
│  │ ✓ Accès à distance qui traverse le NAT d'opérateur   │     │
│  │   (CGNAT) — pas d'IP publique à acheter              │     │
│  │ ✓ Alertes quand un routeur décroche                  │     │
│  │ ✓ Sauvegarde et fichiers de configuration            │     │
│  └──────────────────────────────────────────────────────┘     │
│  ┌─── Pilier 4 : GRANDIR ───────────────────────────────┐     │
│  │ ✓ Multi-routeurs et multi-sites dans un seul compte  │     │
│  │ ✓ Serveur RADIUS centralisé : l'authentification     │     │
│  │   ne dépend plus d'un seul routeur                   │     │
│  │ ✓ Liaison de routeurs : un même ticket valable sur   │     │
│  │   plusieurs bornes, quota partagé                    │     │
│  │ ✓ Console web ET application Android — même compte,   │     │
│  │   mêmes données                                      │     │
│  │ ✓ MFA/TOTP, verrouillage de compte, export et purge  │     │
│  │   RGPD, support avec SLA                             │     │
│  └──────────────────────────────────────────────────────┘     │
└──────────────────────────────────────────────────────────────┘
```

- Grille `1 / 2 / 2` (mobile / md / lg) — **2 × 2 en desktop**, pas 4 colonnes : les listes ont besoin de largeur.
- Chaque carte : pastille d'icône `bg-primary/15 text-primary` + titre + sous-titre `muted` + séparateur `border-t border-border` + liste `✓`.
- La coche est une icône SVG `success`, pas un caractère. Le badge `BIENTÔT` signale ce qui n'est pas encore livré.
- **Règle de communication sur le paiement en ligne (ferme).** Une seule ligne, une seule formulation : `Paiement en ligne — bientôt disponible.` Pas de section, pas d'encart, pas de question de FAQ. N'écrire nulle part le nom d'un prestataire de paiement, d'un opérateur ou d'un moyen de paiement, ni « Mobile Money », « passerelle », « API de paiement », « webhook », « commission », ni le parcours d'achat, le compte marchand ou les clés marchandes. Aucun logo d'opérateur, aucun engagement de date. Un test de non-régression vérifie l'absence de chacun de ces termes dans le HTML rendu.

### 3.4 Preuve technique

```
── hairline, fond surface (bande pleine largeur) ──
┌──────────────────────────────────────────────────────────────┐
│  OVERLINE  SOUS LE CAPOT                                      │
│  H2  Ce n'est pas une surcouche. C'est l'infrastructure.      │
│  LEAD Beaucoup d'outils du marché pilotent un routeur à       │
│       distance. MikroLan fait tourner les briques réseau      │
│       elles-mêmes.                                            │
│                                                               │
│  ┌──────────────────┐ ┌──────────────────┐ ┌───────────────┐  │
│  │ mono: RADIUS     │ │ mono: WireGuard  │ │ mono:RouterOS │  │
│  │ Serveur RADIUS   │ │ Tunnel managé +  │ │ 6 et 7        │  │
│  │ centralisé :     │ │ WSS sur le port  │ │ Compatible    │  │
│  │ authorize,       │ │ 443. Fonctionne  │ │ avec les deux │  │
│  │ accounting,      │ │ derrière NAT et  │ │ générations.  │  │
│  │ CoA, synchro des │ │ CGNAT, et sur    │ │ hAP, RB, CCR. │  │
│  │ clients,         │ │ les réseaux Wi-Fi│ │               │  │
│  │ réconciliation   │ │ qui bloquent les │ │               │  │
│  │ des sessions.    │ │ ports hauts.     │ │               │  │
│  └──────────────────┘ └──────────────────┘ └───────────────┘  │
│                                                               │
│  ┌──── 3 colonnes de chiffres/faits ────┐                     │
│  │ Chiffrement   │ Sauvegardes │ Journal │                     │
│  │ AES-256-GCM   │ chiffrées,  │ d'évén. │                     │
│  │ des accès     │ quotidiennes│ + réten-│                     │
│  │ routeur       │             │ tion    │                     │
│  └───────────────────────────────────────┘                     │
└──────────────────────────────────────────────────────────────┘
```

- Bande `bg-surface` pleine largeur pour casser le rythme (seule section non-`bg`).
- L'étiquette `mono` en `overline` + `font-mono` donne le ton « fiche technique ».
- **Aucun chiffre de performance inventé.** Uniquement des faits vérifiables dans le produit.

### 3.5 Parler à l'équipe  *(remplace la section Tarifs — ANNULÉE)*

> **Aucun prix n'est affiché.** Pas de grille, pas de palier, pas de « à partir de », et **jamais le
> mot « devis »** : on formule cela comme un échange avec l'équipe. Les placeholders `{{PRIX_*}}` et
> `{{ROUTEURS_*}}` de la phase 1 sont supprimés. La page ne consulte plus la grille tarifaire.

```
── hairline ──
┌──────────────────────────────────────────────────────────────┐
│  H2  Parlons de votre installation.              (prose)      │
│  LEAD La gestion locale de votre routeur est gratuite, sans   │
│       limite de durée. L'inscription ouvre 7 jours d'essai    │
│       complet, accès à distance compris, sans carte           │
│       bancaire.                                               │
│  P    Chaque parc est différent : un routeur dans une cour,   │
│       ou vingt bornes sur plusieurs sites. Dites-nous ce que  │
│       vous exploitez, et nous vous dirons comment MikroLan    │
│       s'y branche — et ce que ça vous coûtera.                │
│                                                               │
│  ▸ Écrire sur WhatsApp       ▸ Télécharger pour Android       │
└──────────────────────────────────────────────────────────────┘
```

- Le bouton WhatsApp n'est rendu que si le numéro est configuré (`PlatformConfig.support_whatsapp`,
  **réutilisé tel quel**, jamais remplacé). S'il manque, seul le CTA de téléchargement reste.
- C'est aussi la cible du CTA secondaire du hero (`Parler à l'équipe`, ancre `#equipe`).

### 3.6 Téléchargement

```
── hairline, fond surface ──
┌──────────────────────────────────────────────────────────────┐
│  H2  Télécharger MikroLan pour Android                        │
│                                                               │
│  ┌── carte principale ──────────────────────────────────┐     │
│  │  ◠ MikroLan                                          │     │
│  │  Version {{APK_VERSION}}  ·  {{APK_TAILLE}}          │     │
│  │  Publiée le {{APK_DATE}}  ·  Android 8.0 ou plus      │     │
│  │                                                      │     │
│  │  ▸ Télécharger l'APK        (→ mikrolan.net/apk)     │     │
│  │                                                      │     │
│  │  ── Empreintes de vérification ──────────────        │     │
│  │  SHA-256 du fichier                                  │     │
│  │  mono, cassable: {{APK_SHA256}}          [copier]    │     │
│  │  SHA-256 du certificat de signature                  │     │
│  │  mono, cassable: {{CERT_SHA256}}         [copier]    │     │
│  │                                                      │     │
│  │  muted: Comparez ces empreintes avant d'installer.   │     │
│  │  Si elles ne correspondent pas, le fichier n'est     │     │
│  │  pas le nôtre : ne l'installez pas.                  │     │
│  │  ▸ Comment vérifier une empreinte                    │     │
│  └──────────────────────────────────────────────────────┘     │
│                                                               │
│  muted: iOS n'est pas encore disponible. ▸ Être prévenu       │
└──────────────────────────────────────────────────────────────┘
```

- **Le bouton pointe vers `/apk` du backend** (redirection 302 vers l'URL signée). Il ne contient jamais d'URL de fichier.
- Les empreintes : `<code>` en `break-all`, avec un bouton copier (≈ 20 lignes de JS client, le seul de tout le site — ou zéro JS si on accepte la sélection manuelle, voir arbitrage A5).
- **Les deux champs d'empreinte sont la raison d'être de cette section.** Un concurrent les affiche vides ; nous les remplissons. S'ils sont vides au lancement, on n'affiche pas le bloc du tout plutôt qu'un cadre vide.
- Le repo a déjà un canal de release signé (`app-releases`) : les valeurs peuvent venir de là au build.

### 3.7 Installation en 4 étapes

```
┌──────────────────────────────────────────────────────────────┐
│  H2  Installer en 4 étapes                                    │
│  LEAD MikroLan n'est pas encore sur le Play Store.            │
│       L'installation prend deux minutes.                      │
│                                                               │
│  ① Téléchargez le fichier                                     │
│    Touchez « Télécharger l'APK ». Si le navigateur affiche    │
│    « Fichier potentiellement dangereux », touchez             │
│    Télécharger quand même.                                    │
│                                                               │
│  ② Ouvrez le fichier .apk                                     │
│    Depuis la notification ou le dossier Téléchargements.       │
│                                                               │
│  ③ Autorisez cette source                                     │
│    Android demande une autorisation d'installation. Une       │
│    seule fois, pour ce navigateur.                            │
│                                                               │
│  ④ Passez l'analyse Play Protect                              │
│    Touchez Analyser l'appli, puis Installer quand il indique  │
│    « Cette appli semble sûre ».                               │
│                                                               │
│  ┌── encart warning (border-l-2 border-warning) ────────┐     │
│  │ Pourquoi Android prévient                            │     │
│  │ L'avertissement ne veut pas dire que l'application    │     │
│  │ est dangereuse : Android affiche le même message pour │     │
│  │ toute application installée hors du Play Store.       │     │
│  │ Notre APK est signé avec notre propre certificat —    │     │
│  │ l'empreinte publiée plus haut vous permet de le       │     │
│  │ vérifier vous-même.                                   │     │
│  └──────────────────────────────────────────────────────┘     │
└──────────────────────────────────────────────────────────────┘
```

- Pastilles numérotées `rounded-full bg-primary` (motif `ol.steps` déjà présent dans `public-download.page.ts` — on le reprend, c'est notre convention).
- La page backend a **5** étapes (la 5ᵉ est « créez votre compte »). Le brief en demande 4 : je fusionne la création de compte dans la section suivante. → cohérence à vérifier, arbitrage A4.

### 3.8 FAQ

Accordéon natif `<details>/<summary>` — **zéro JS**, accessible par défaut, et `Ctrl+F` trouve le contenu dans les navigateurs récents.

```
┌──────────────────────────────────────────────────────────────┐
│  H2  Questions fréquentes                       (max-w-3xl)   │
│  ▾ Faut-il une IP publique ou un abonnement fibre pro ?       │
│  ▾ Ça marche avec quels routeurs MikroTik ?                   │
│  ▾ Dois-je installer quelque chose sur le routeur ?           │
│  ▾ Mes tickets existants restent-ils valables ?               │
│  ▾ Que se passe-t-il si Internet tombe ?                      │
│  ▾ Comment vous empêchez un vendeur de revendre à côté ?      │
│  ▾ Pourquoi l'application n'est pas sur le Play Store ?       │
│  ▾ Comment je paie ?                                          │
│  ▾ Puis-je gérer plusieurs sites avec un seul compte ?        │
│  ▾ Mes données d'accès au routeur sont-elles protégées ?      │
│  ▾ Puis-je arrêter et récupérer mes données ?                 │
└──────────────────────────────────────────────────────────────┘
```

### 3.9 CTA de fin

```
┌──────────────────────────────────────────────────────────────┐
│  (carte pleine largeur, border-primary/30, halo très léger)   │
│  H2  Essayez MikroLan sur votre routeur, aujourd'hui.         │
│  LEAD 7 jours d'essai complet. Pas de carte bancaire.         │
│       Installation en deux minutes.                           │
│  ▸ Télécharger pour Android      ▸ WhatsApp                   │
└──────────────────────────────────────────────────────────────┘
```

### 3.10 Pied de page

```
── hairline ──
┌──────────────────────────────────────────────────────────────┐
│ ◠ MikroLan            Produit      Ressources   Légal         │
│ Plateforme de         Fonctions    Installation Conditions    │
│ gestion de hotspots   Technique    FAQ          d'utilisation │
│ MikroTik.             Tarifs       Console web  Confidentialité│
│                       Télécharger  Statut       Accès distant │
│                                                               │
│ Contact : WhatsApp {{WHATSAPP}} · {{EMAIL_CONTACT}}           │
│ Réseaux : {{TIKTOK}} · {{FACEBOOK}}                           │
│ ──                                                            │
│ © 2026 MikroLan. {{MENTION_LEGALE_SOCIETE}}                   │
│ MikroTik et RouterOS sont des marques de Mikrotikls SIA.      │
│ MikroLan n'est pas affilié à Mikrotikls SIA.                  │
│ (petit, muted, dernière ligne : mention de périmètre, §5-10)  │
└──────────────────────────────────────────────────────────────┘
```

- Les liens légaux pointent vers les pages backend existantes (`/download/conditions`, `/download/confidentialite`, `/download/acces-distant`) — **on ne réécrit pas les textes légaux**.
- La clause de non-affiliation MikroTik n'est pas optionnelle : on utilise leur marque dans notre positionnement.
- La **mention de périmètre** (texte exact en §5-10) est la dernière ligne du pied de page : taille `0.75rem`, couleur `muted`, **sans titre, sans encadré, sans icône, sans section dédiée**. Elle ne doit jamais être mise en avant ni reprise ailleurs sur le site.

---

## 4. Inventaire des composants

Tout sous `site/src/components/`. Rien n'est importé depuis `web/` (dépendance croisée interdite) : les primitives sont **réécrites** avec les mêmes tokens.

### 4.1 Primitives (`components/ui/`) — portage de `web/src/components/ui.tsx`

| Composant | Props | Note |
|---|---|---|
| `Button` | `variant: 'primary' \| 'ghost' \| 'whatsapp'`, `href`, `size: 'md' \| 'lg'` | Rend un `<a>` (le site n'a aucun formulaire). Variante `whatsapp` nouvelle. |
| `Card` | `children`, `className`, `highlight?: boolean` | `rounded-2xl border border-border bg-surface p-5` — identique console. `highlight` → `border-primary ring-1 ring-primary/30`. |
| `Badge` | `tone: 'primary' \| 'success' \| 'warning' \| 'muted'` | Identique console. |
| `Icon` | `name`, `size` | Sprite SVG inline, **jamais** de librairie d'icônes (poids). ~14 icônes. |
| `Logo` | `size` | SVG inline repris du repo (arcs Wi-Fi + point). |

### 4.2 Blocs de mise en page (`components/layout/`)

| Composant | Rôle |
|---|---|
| `SiteHeader` | En-tête sticky, nav d'ancres, CTA |
| `SiteFooter` | Pied de page 4 colonnes |
| `Section` | `id`, `title`, `overline?`, `lead?`, `tone: 'default' \| 'surface'`, `width: 'wide' \| 'prose'` — gère `aria-labelledby` et le rythme vertical. **Toute section passe par lui.** |
| `Container` | `max-w-6xl` / `max-w-3xl` + padding horizontal |

### 4.3 Blocs de section (`components/sections/`)

`Hero`, `ProblemSection`, `PillarsSection`, `TechProofSection`, `PricingSection`, `DownloadSection`, `InstallSection`, `FaqSection`, `FinalCta` — un fichier chacun, **sans état**, données injectées en props.

### 4.4 Éléments spécialisés (`components/`)

| Composant | Rôle |
|---|---|
| `PillarCard` | Icône + titre + sous-titre + liste `✓` |
| `PricingCard` | Prix + limite + liste + CTA, `highlight` |
| `StepList` | `<ol>` à pastilles numérotées |
| `Hash` | `<code>` d'empreinte, `break-all`, bouton copier, rend `null` si la valeur est vide |
| `Faq` | `<details>/<summary>` stylés, chevron CSS |
| `Callout` | `tone: 'primary' \| 'warning' \| 'danger'`, filet gauche |
| `PhoneFrame` | Cadre de téléphone autour d'une capture, `width`/`height` figés |

### 4.5 Contenu (`src/content/`) — séparé du rendu

Tout le texte et les données vivent dans des modules TypeScript typés (`as const`, interfaces explicites, **aucun `any`**) : `pillars.ts`, `pricing.ts`, `faq.ts`, `install.ts`, `problems.ts`, `tech.ts`, `site.ts` (nom, liens, contacts, placeholders). Changer un prix = changer une ligne de données, jamais du JSX.

### 4.6 Arborescence prévue

```
site/
├── DESIGN.md                 ← ce fichier
├── DEPLOY.md                 ← (phase 2) bloc Caddy + recette, à appliquer par l'infra
├── package.json              ← next, react, tailwind, typescript. Rien d'autre.
├── tsconfig.json             ← strict: true, noUncheckedIndexedAccess
├── tailwind.config.ts        ← tokens §2 (copiés de web/, + glow/hairline/whatsapp)
├── next.config.mjs           ← output: 'export' (statique pur)
├── postcss.config.mjs
├── public/
│   ├── captures/             ← {{CAPTURE_*}} à fournir
│   └── og.png                ← image Open Graph
└── src/
    ├── app/
    │   ├── layout.tsx        ← metadata, lang="fr", globals.css
    │   ├── page.tsx          ← assemble les 9 sections
    │   ├── globals.css       ← copie de web/src/app/globals.css + 3 ajouts
    │   ├── opengraph-image / icon
    │   ├── robots.ts, sitemap.ts
    │   └── not-found.tsx
    ├── components/ (§4.1–4.4)
    └── content/   (§4.5)
```

**Dépendances : `next`, `react`, `react-dom`, `tailwindcss`, `typescript`, `autoprefixer`, `postcss`. Point final.** Pas d'animation, pas d'icônes, pas d'analytics tiers.

---

## 5. Copywriting complet (français)

> Placeholders `{{...}}` = valeur que je refuse d'inventer. Liste complète en §7.

### Meta

- **`<title>`** : `MikroLan — Gérez vos hotspots MikroTik depuis votre téléphone`
- **`description`** : `Vendez vos tickets Wi-Fi, surveillez vos routeurs MikroTik et coupez la fraude vendeur. RADIUS centralisé, accès à distance derrière CGNAT, application Android et console web. Essai 7 jours.`
- **OG title** : `MikroLan — L'infrastructure de votre hotspot`

### En-tête

Nav : `Fonctions` · `Technique` · `Tarifs` · `FAQ` — CTA : `Télécharger` — lien : `Connexion`

### 1. Hero

- **Overline** : `PLATEFORME DE GESTION DE HOTSPOTS MIKROTIK`
- **H1** : `Pilotez vos hotspots MikroTik comme un opérateur.`
- **Chapô** : `Vendez vos tickets, surveillez vos routeurs et coupez la fraude — depuis votre téléphone, où que vous soyez. Même derrière un NAT d'opérateur.`
- **CTA 1** : `Télécharger pour Android`
- **CTA 2** : `Parler à l'équipe`
- **Meta** : `Version {{APK_VERSION}} · {{APK_TAILLE}} · Android 8.0 ou plus`
- **Bandeau de preuve** : `RADIUS centralisé` · `Tunnel WireGuard managé` · `RouterOS 6 et 7` · `7 jours d'essai`

*Alternatives de H1, à trancher (arbitrage A3) :*
- B — `Votre hotspot, enfin sous contrôle.` (plus simple, moins technique)
- C — `Arrêtez de gérer votre hotspot à l'aveugle.` (angle douleur, aligné sur l'angle pub Facebook déjà testé)

### 2. Le problème

- **H2** : `Gérer un hotspot à l'aveugle, ça coûte cher.`
- **Chapô** : `Les tickets partent, l'argent ne rentre pas toujours, et quand un routeur tombe vous l'apprenez par un client mécontent. Ce n'est pas un problème de matériel. C'est un problème d'outil.`

| Carte | Titre | Texte |
|---|---|---|
| 1 | `Vous ne savez pas ce qui se vend` | `Combien de tickets sont partis aujourd'hui ? Lesquels ont été utilisés ? Sans réponse chiffrée, vous pilotez votre activité au ressenti — et vous découvrez les écarts en fin de mois, quand il est trop tard.` |
| 2 | `Le vendeur vend à côté` | `Un lot de tickets confié à un agent peut être revendu deux fois, ou pas déclaré du tout. Tant que personne ne vérifie le ticket au moment de l'usage, la fuite est invisible.` |
| 3 | `Un routeur tombe, vous prenez la route` | `Le hotspot est à vingt kilomètres, il ne répond plus, et la seule façon de savoir pourquoi est d'y aller. Une panne de dix minutes devient une journée perdue.` |

- **Encart** : `Avec MikroLan : chaque ticket est tracé, chaque vendeur est responsable de son lot, et chaque routeur reste joignable à distance.` → `Voir comment`

### 3. Les quatre piliers

- **Overline** : `LA PLATEFORME`
- **H2** : `Quatre choses à faire. Un seul outil.`
- **Chapô** : `Vendre, contrôler, superviser, grandir. L'application Android et la console web travaillent sur le même compte et les mêmes données.`

**Pilier 1 — Vendre** · sous-titre `Tickets, impression, vendeurs`
1. `Génération de tickets illimitée : par lots, avec la durée, le quota de données et le profil de votre choix.`
2. `Impression A4 jusqu'à 50 tickets par page, avec ou sans QR code.`
3. `Paiement en ligne — bientôt disponible.` **[BIENTÔT]** — formulation unique et close ; voir la règle en §3.3.
4. `Comptes vendeurs : chaque agent a son accès, son périmètre et son historique.`
5. `Page de connexion personnalisable : cinq modèles, publiés directement sur le routeur depuis l'application.`

**Pilier 2 — Contrôler** · `Anti-fraude, rapports, caisse`
1. `Vérificateurs de tickets : votre agent contrôle le ticket au moment de l'usage. Un ticket déjà consommé ne peut pas être revendu. Personne d'autre sur le marché ne propose cela.`
2. `Rapport de ventes par routeur, par vendeur et par jour — chiffré, pas estimé.`
3. `Caisse et revenu du jour, en temps réel.`
4. `Journal d'événements horodaté : qui a généré, qui a imprimé, qui a modifié quoi.`
5. `Confidentialité des revenus : masquez les montants d'un geste quand quelqu'un regarde votre écran.`

**Pilier 3 — Superviser** · `Diagnostic, santé du routeur, accès distant`
1. `Sessions actives, charge CPU, mémoire et temps de fonctionnement — sans ouvrir WinBox.`
2. `Diagnostic automatique : l'application repère les erreurs de configuration du routeur et propose la correction.`
3. `Accès à distance qui traverse le NAT d'opérateur. Pas d'IP publique à acheter, pas de redirection de port à négocier.`
4. `Alerte quand un routeur décroche — vous le savez avant vos clients.`
5. `Sauvegardes et fichiers de configuration accessibles depuis l'application.`

**Pilier 4 — Grandir** · `Multi-routeurs, RADIUS, multi-sites`
1. `Plusieurs routeurs et plusieurs sites dans un seul compte, avec une vue consolidée.`
2. `Serveur RADIUS centralisé : l'authentification de vos clients ne dépend plus d'un routeur isolé.`
3. `Liaison de routeurs : un même ticket valable sur plusieurs bornes, avec un quota partagé.`
4. `Console web et application Android : le même compte, les mêmes données, l'outil qui vous arrange.`
5. `Double authentification, verrouillage de compte, export et purge de vos données, support avec engagement de délai.`

### 4. Preuve technique

- **Overline** : `SOUS LE CAPOT`
- **H2** : `Ce n'est pas une surcouche. C'est l'infrastructure.`
- **Chapô** : `Beaucoup d'outils se contentent de piloter à distance les écrans de votre routeur. MikroLan fait tourner les briques réseau elles-mêmes : c'est ce qui permet de grandir au-delà d'un seul boîtier.`

| Étiquette | Titre | Texte |
|---|---|---|
| `RADIUS` | `Authentification centralisée` | `Un vrai serveur RADIUS : autorisation, comptabilisation des sessions, changement d'autorisation en cours de session (CoA), synchronisation des clients et réconciliation automatique. Vos forfaits et vos quotas vivent sur la plateforme, pas dans la mémoire d'un routeur.` |
| `WIREGUARD` | `Accès distant managé` | `Un tunnel WireGuard monté et maintenu pour vous, avec un repli en WebSocket sécurisé sur le port 443. Il traverse les NAT d'opérateur (CGNAT) et les réseaux Wi-Fi qui bloquent les ports non standards. Rien à configurer chez votre fournisseur d'accès.` |
| `ROUTEROS` | `RouterOS 6 et 7` | `Compatible avec les deux générations, des hAP aux CCR. Les opérations sur le routeur sont idempotentes : relancer une action ne casse jamais une configuration déjà en place.` |

Bandeau de faits :
- `Chiffrement AES-256-GCM` — `Les identifiants de vos routeurs sont chiffrés au repos. Nous ne les lisons pas.`
- `Sauvegardes chiffrées` — `Base de données sauvegardée chaque nuit, chiffrée, avec restauration à un instant donné.`
- `Journal et rétention` — `Journal d'événements, durée de conservation paramétrable, export et purge de vos données sur demande.`

### 5. Parler à l'équipe

- **H2** : `Parlons de votre installation.`
- **Chapô** : `La gestion locale de votre routeur est gratuite, sans limite de durée. L'inscription ouvre 7 jours d'essai complet, accès à distance compris, sans carte bancaire.`
- **Corps** : `Chaque parc est différent : un routeur dans une cour, ou vingt bornes sur plusieurs sites. Dites-nous ce que vous exploitez, et nous vous dirons comment MikroLan s'y branche — et ce que ça vous coûtera.`
- CTA : `Écrire sur WhatsApp` · `Télécharger pour Android`

**Interdits dans cette section** : tout montant, toute devise, tout nom de palier, « / mois », « à partir de », « devis », « tarif », « abonnement à … ». Un test de non-régression vérifie l'absence de `FCFA`, `XOF`, `/ mois`, `Tarifs`, `devis` et des noms de paliers dans le HTML rendu.

### 6. Téléchargement

- **H2** : `Télécharger MikroLan pour Android`
- **Chapô** : `Le fichier d'installation officiel, avec ses empreintes de vérification.`
- **CTA** : `Télécharger l'APK`
- **Meta** : `Version {{APK_VERSION}} · {{APK_TAILLE}} · publiée le {{APK_DATE}} · Android 8.0 ou plus`
- **Titre du bloc empreintes** : `Empreintes de vérification`
- Libellés : `SHA-256 du fichier` / `SHA-256 du certificat de signature`
- **Avertissement** : `Comparez ces empreintes avant d'installer. Si elles ne correspondent pas, le fichier ne vient pas de nous : ne l'installez pas.` → `Comment vérifier une empreinte`
- **iOS** : `MikroLan est disponible sur Android pour le moment. La version iPhone est en préparation.`

### 7. Installation

- **H2** : `Installer en 4 étapes`
- **Chapô** : `MikroLan n'est pas encore sur le Play Store. L'installation prend deux minutes.`

1. `Téléchargez le fichier` — `Touchez « Télécharger l'APK ». Si votre navigateur affiche « Fichier potentiellement dangereux », touchez Télécharger quand même.`
2. `Ouvrez le fichier .apk` — `Depuis la notification de téléchargement, ou depuis le dossier Téléchargements de votre téléphone.`
3. `Autorisez cette source` — `Android vous demande d'autoriser l'installation depuis votre navigateur. Acceptez : la question n'est posée qu'une fois.`
4. `Passez l'analyse de Play Protect` — `Si Google Play Protect affiche « Analyse d'appli recommandée », touchez Analyser l'appli — surtout pas « Ne pas installer ». Quand il indique « Cette appli semble sûre », touchez Installer.`

- **Encart warning** — titre `Pourquoi Android vous prévient` : `L'avertissement ne dit pas que l'application est dangereuse. Android affiche exactement le même message pour toute application installée en dehors du Play Store, quelle qu'elle soit. Notre fichier est signé avec notre propre certificat, et nous en publions l'empreinte ci-dessus : vous pouvez vérifier vous-même qu'il vient bien de nous.`
- **Note connexion lente** : `Sur une connexion lente, le téléchargement peut prendre plusieurs minutes. N'éteignez pas l'écran avant la fin.`

### 8. FAQ

| Question | Réponse |
|---|---|
| `Faut-il une IP publique ou un abonnement professionnel ?` | `Non. MikroLan monte un tunnel WireGuard managé entre votre routeur et la plateforme, avec un repli sur le port 443. Il fonctionne derrière le NAT d'opérateur (CGNAT), là où une redirection de port classique est impossible. Vous n'avez rien à demander à votre fournisseur d'accès.` |
| `Quels routeurs MikroTik sont compatibles ?` | `Les équipements sous RouterOS 6 et RouterOS 7, des hAP aux CCR. Si votre routeur accepte l'API RouterOS, MikroLan sait le piloter.` |
| `Dois-je installer quelque chose sur le routeur ?` | `Aucun paquet tiers. MikroLan configure votre routeur avec les fonctions natives de RouterOS (hotspot, RADIUS, WireGuard). Toutes les opérations sont idempotentes : on vérifie avant de créer, on ne casse pas une configuration existante.` |
| `Mes tickets déjà générés restent-ils valables ?` | `Oui. Les tickets déjà présents sur le routeur continuent de fonctionner. MikroLan s'ajoute à votre installation, il ne la remplace pas.` |
| `Que se passe-t-il si ma connexion Internet tombe ?` | `Votre hotspot continue de fonctionner : l'authentification locale du routeur reste en place et vos clients connectés ne sont pas coupés. Vous perdez seulement la supervision à distance, le temps que la liaison revienne.` |
| `Comment empêchez-vous un vendeur de revendre un ticket à côté ?` | `Par les vérificateurs de tickets. Votre agent contrôle le ticket au moment où le client s'en sert ; un ticket déjà consommé est refusé. Chaque lot est rattaché à un vendeur, et le rapport de ventes vous donne le détail par agent.` |
| `Pourquoi l'application n'est-elle pas sur le Play Store ?` | `Parce qu'elle a besoin d'accéder directement à votre routeur sur le réseau local, ce qui demande des autorisations réseau que la distribution Play encadre strictement. Nous distribuons donc un APK signé, dont nous publions les empreintes pour que vous puissiez le vérifier.` |
| `Puis-je gérer plusieurs sites avec un seul compte ?` | `Oui. Plusieurs routeurs et plusieurs sites cohabitent dans un même compte, avec une vue consolidée des ventes et de l'état du parc. L'offre Entreprise ajoute la liaison de routeurs : un même ticket valable sur plusieurs bornes, avec un quota partagé.` |
| `Mes identifiants de routeur sont-ils protégés ?` | `Ils sont chiffrés au repos en AES-256-GCM. L'accès à distance ne s'active qu'après votre autorisation explicite, et vous pouvez la retirer à tout moment.` |
| `Puis-je arrêter et récupérer mes données ?` | `Oui, à tout moment et sans préavis. Vous pouvez exporter vos données ou demander leur suppression définitive depuis votre compte.` |

### 9. CTA de fin

- **H2** : `Essayez MikroLan sur votre routeur, aujourd'hui.`
- **Chapô** : `7 jours d'essai complet, accès à distance compris. Pas de carte bancaire. Installation en deux minutes.`
- CTA : `Télécharger pour Android` · `Écrire sur WhatsApp`

### 10. Pied de page

- Baseline : `La plateforme de gestion de hotspots MikroTik.`
- Colonnes : **Produit** (`Fonctions`, `Technique`, `Tarifs`, `Télécharger`) · **Ressources** (`Installation`, `FAQ`, `Console web`, `Support`) · **Légal** (`Conditions d'utilisation`, `Politique de confidentialité`, `Autorisation d'accès distant`)
- `Contact : WhatsApp {{WHATSAPP}} · {{EMAIL_CONTACT}}`
- `© 2026 MikroLan. {{MENTION_LEGALE_SOCIETE}}`
- `MikroTik et RouterOS sont des marques déposées de Mikrotikls SIA. MikroLan n'est pas affilié à Mikrotikls SIA.`
- Mention de périmètre, **texte exact, en petit et en `muted`, dernière ligne du pied de page** : `MikroLan est un logiciel d'administration de routeurs MikroTik. Il ne fournit aucun accès à Internet et ne revend aucune connectivité. L'exploitation d'un réseau ouvert au public relève de la seule responsabilité de son exploitant, qui doit détenir les autorisations requises.`

---

## 6. Arbitrages — tranchés

| # | Sujet | Décision |
|---|---|---|
| **A1** | Grille tarifaire | **Aucun prix affiché.** Section Tarifs supprimée, placeholders `{{PRIX_*}}` / `{{ROUTEURS_*}}` supprimés, la page ne consulte plus `TiersService`. Remplacée par « Parler à l'équipe » (§3.5 / §5-5) : essai 7 jours + gratuité locale, sans montant, sans le mot « devis ». La contradiction entre la grille du seed et celle de la pub Facebook **n'est donc plus un sujet pour le site** — elle reste un sujet pour la pub. |
| **A2** | Domaine | **Pas de site séparé.** La vitrine est la page publique existante, transformée en place dans `backend/src/modules/app-releases/`. `backend/deploy/Caddyfile.download` **non modifié**, aucune nouvelle route, aucun second domaine. Aucun projet Next.js créé. |
| **A3** | Ton / H1 | **A** — `Pilotez vos hotspots MikroTik comme un opérateur.` |
| **A4** | Version / taille / date / SHA-256 | **Lues depuis la base**, jamais écrites en dur. `AppReleasesService.latestForTenant()` expose déjà `versionName`, `fileSize`, `publishedAt` et `sha256` ; `PublicRelease` a été étendu avec `sha256`. Le SHA-256 du **certificat de signature** n'a aucune source en base : c'est un `TODO` explicite dans le code. |
| **A5** | JS | **Abandonné.** La CSP est `default-src 'none'` sans `script-src` : aucun `<script>` ne peut s'exécuter. Le bouton « copier l'empreinte » est donc impossible sans affaiblir la CSP — on y renonce. L'empreinte est sélectionnable à la main (`word-break: break-all`). |
| **A6** | Captures | **Gabarit SVG en ligne** aux dimensions définitives (300 × 600). La CSP interdit aussi `<img>` (`img-src` retombe sur `'none'`) : une vraie capture devra être intégrée en SVG en ligne, ou la CSP rediscutée séparément. |
| **A7** | Paiement en ligne | Une ligne, badge `BIENTÔT`, formulation unique et close (§3.3). |
| **A8** | Analytics | **Aucun.** Pas de cookie, pas de bandeau. |

### 6.1 Ce que la CSP a interdit

La CSP posée par le contrôleur est `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. Elle n'a **pas** été modifiée. Conséquences subies, par choix :

| Besoin | Verdict | Contournement retenu |
|---|---|---|
| `<script>` (bouton copier, menu burger, apparition au scroll) | **Interdit** — pas de `script-src`, `default-src 'none'` s'applique | Abandonné. FAQ en `<details>` natif, en-tête à bordure permanente, pas de burger (le nav disparaît simplement sous 900 px). |
| `<img>`, y compris en `data:` | **Interdit** — `img-src` retombe sur `'none'` | Toutes les illustrations sont des SVG **en ligne** dans le document (pas une requête réseau, donc pas soumis à la CSP). |
| Police web | **Interdit** — `font-src` retombe sur `'none'` | Police système. Aucun regret : c'est aussi le bon choix en 3G. |
| CSS en ligne | **Autorisé** par `style-src 'unsafe-inline'`, déjà présent | Feuille unique dans un `<style>`, tokens de la console. |

## 7. TODO restants — valeurs que je n'ai pas et que je n'invente pas

Elles sont marquées `TODO(contenu)` / `TODO(visuel)` dans `public-download.page.ts`, dans un objet
`TODO` unique en haut du fichier, visible en relecture. **Règle appliquée partout : une valeur vide
n'est pas rendue du tout** — pas de cadre vide, pas de « — », pas de libellé orphelin.

| Constante | Valeur attendue | Conséquence tant qu'elle est vide |
|---|---|---|
| `TODO.certSha256` | SHA-256 du certificat de signature (`keytool -list` sur le keystore de release) | La ligne « SHA-256 du certificat de signature » n'apparaît pas. Si l'APK n'a pas non plus de `sha256` en base, **tout le bloc d'empreintes disparaît**. |
| `TODO.legalEntity` | Raison sociale, forme juridique, immatriculation, siège — **mention légale obligatoire sur un site commercial** | Le pied de page affiche `© MikroLan` seul. |
| `TODO.contactEmail` | Adresse e-mail publique | Aucun lien e-mail dans le pied de page. |
| `TODO.tiktokUrl` | URL du compte TikTok | Aucun lien TikTok. |
| `TODO.facebookUrl` | URL de la page Facebook | Aucun lien Facebook. |
| `SHOT_PLACEHOLDER` (`TODO(visuel)`) | Capture d'écran de l'application | Gabarit SVG neutre de 300 × 600, aux dimensions définitives (le remplacement ne décalera rien). |

Valeurs **non** concernées, car lues à l'exécution : `versionName`, `fileSize`, `publishedAt` et
`sha256` viennent de `AppReleasesService.latestForTenant()` ; le numéro WhatsApp vient de
`PlatformConfig.support_whatsapp` et **celui déjà en place a été réutilisé tel quel**, non remplacé.

## 8. Ce qui a été implémenté

| Fichier | Nature du changement |
|---|---|
| `backend/src/modules/app-releases/public-download.page.ts` | Réécrit : la page de téléchargement devient la vitrine (9 sections). CSS en ligne avec les tokens de la console, SVG en ligne, aucun script, aucune image distante. |
| `backend/src/modules/app-releases/public-download.controller.ts` | `TiersService` retiré (plus de tarifs) ; `extras()` ne lit plus que le contact ; docblock mis à jour. Les routes, la CSP, le `no-store` et le 302 vers l'URL signée sont **inchangés**. |
| `backend/src/modules/app-releases/app-releases.module.ts` | `SubscriptionsModule` retiré : plus aucune dépendance, la page n'affiche plus de prix. |
| `backend/src/modules/app-releases/public-download.controller.spec.ts` | Tests mis à jour + non-régressions ajoutées : absence de prix, silence sur le paiement en ligne, vocabulaire interdit, mention de périmètre, bloc d'empreintes absent si vide, 4 piliers et preuve technique. |
| `site/DESIGN.md` | Ce document, aligné sur les décisions. |

**Non touché, volontairement** : `backend/deploy/**` (dont `Caddyfile.download`),
`backend/src/modules/legal/**`, `backend/src/modules/subscriptions/**`, `backend/src/common/whatsapp.ts`,
`backend/prisma/schema.prisma`, `mobile/**`, `web/**`.

### Code partagé laissé intact (signalé, non modifié)

| Dépendance | Pourquoi je n'y touche pas |
|---|---|
| `../legal/legal.content` (`TERMS_HTML`, `PRIVACY_HTML`, `REMOTE_ACCESS_HTML`) | Textes légaux partagés avec `/api/legal/*`. La page les sert tels quels, en réécrivant seulement les liens internes en relatif (comportement d'origine, inchangé). **Les pages légales gardent donc leur propre habillage, visuellement différent de la vitrine.** Les aligner demanderait de modifier `legal/**` — hors périmètre. |
| `../../common/whatsapp` (`SUPPORT_WHATSAPP_KEY`, `whatsappLink`) | Partagé. Utilisé tel quel. |
| `PlatformConfig.support_whatsapp` | Numéro déjà en place, réutilisé sans modification. |
| `AppRelease.sha256` | Champ déjà présent en base et déjà exposé par `TenantReleaseView` — aucune migration nécessaire. |

### Resté hors du périmètre / non fait

- Aucun projet Next.js, aucun `package.json` sous `site/` : la décision A2 a rendu l'échafaudage inutile.
- Pas de `site/DEPLOY.md` : le Caddyfile ne doit pas changer, il n'y a rien à déployer de plus.
- Pas d'i18n, pas de blog, pas de formulaire, pas d'analytics.
- **Aucune page ni section sur la réglementation, les licences ou un régulateur.** Les seuls contenus
  légaux sont les trois liens du pied de page et la mention de périmètre. Cette exclusion annule une
  consigne initiale et ne doit pas être réintroduite.
