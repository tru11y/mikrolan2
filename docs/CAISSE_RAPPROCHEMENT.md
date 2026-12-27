# Rapprochement de caisse vendeur — conception v1

Statut : **conception, non implémentée**. Aucune ligne de code applicatif n'est écrite tant que ce document n'est pas validé.
Branche : `feat/caisse-rapprochement`. Date : 2026-12-15.
**Révision 2** — l'attribution se fait par **fraction de lot** (§2.3). La v1 de ce document supposait « un lot = un vendeur » ; le fondateur a tranché : sur le terrain les liasses sont coupées. Tout le reste de la conception est validé et inchangé.

**Révision 3 — IMPLÉMENTÉE.** Conception validée, phase 2 livrée sur `feat/caisse-rapprochement`. Les noms définitifs diffèrent légèrement de la conception : le confiage s'appelle `VendorTicketHandout` (et non `VendorBatchAssignment`, abandonné avec le modèle « un lot = un vendeur »), et les routes sont préfixées `/vendor-cash`. Voir §12 pour l'état réel du code.

---

## 1. Le problème, dit simplement

L'exploitant confie des tickets imprimés à un vendeur de kiosque. Le vendeur les vend, puis remet de l'argent.
Aujourd'hui l'application sait :

- combien de tickets ont été générés dans un lot (`VoucherBatch.quantity` / `generated`) ;
- quels tickets ont été activés, quand, et à quel prix (`Voucher.usedAt`, `Voucher.priceXofAtActivation`) ;
- le chiffre d'affaires par routeur et par période (`revenue.service.ts`).

Elle ne sait pas :

- **à qui** des tickets ont été confiés (aucun champ ne relie un `Voucher` ou un `VoucherBatch` à un vendeur) ;
- **combien d'argent** un vendeur a remis (aucun montant n'existe côté vendeur : `mobile/app/vendeurs.tsx` ne gère que création, affectation à un routeur, mot de passe, révocation) ;
- donc **l'écart** entre les deux.

Le rapprochement de caisse comble exactement ces deux trous : une sortie attribuée, une entrée déclarée.

---

## 2. Modèle métier

### 2.1 Les deux faits à enregistrer

| Fait | Nom retenu | Qui le saisit | Quand |
|---|---|---|---|
| « J'ai confié ces 50 tickets à Koffi » | **Confiage** (`VendorTicketHandout`) | OWNER / ADMIN | au moment de couper la liasse, depuis l'écran du lot |
| « Koffi m'a remis 42 000 F » | **Remise de caisse** (`CashRemittance`) | OWNER / ADMIN | à la réception de l'argent |

Le vendeur (`TICKET_VERIFIER`) ne saisit rien, et ne voit pas son écart (arbitrage A3, tranché : non en v1).

### 2.2 Questions tranchées

**Q1 — Sur quelle unité attribue-t-on les tickets ?**

Le lot entier ne tient pas : les exploitants coupent les liasses et servent plusieurs vendeurs depuis un même lot imprimé. L'affectation au routeur (`TicketVerifierAssignment`, existante) ne dit que *où* le vendeur travaille, pas ce qu'il a en main.

→ **Tranché : l'unité d'attribution est le ticket**, mais la saisie se fait par **quantité prise au sommet de la pile** (§2.3). Le modèle est fin, le geste est grossier.

**Q2 — Sur quelle période se fait le rapprochement ? (validé, inchangé)**

→ **L'intervalle entre deux remises, pour un couple (vendeur, routeur).** La remise N porte sur `]dateRemise(N-1), dateRemise(N)]` ; la première sur `]date du premier confiage, dateRemise(1)]`. Clôture séquentielle, pas de découpage calendaire : aucune période n'est oubliée ni comptée deux fois, et le cumul des écarts égale toujours l'écart depuis le début.

**Q3 — Pourquoi le couple (vendeur, routeur) ?**

`TicketVerifierAssignment.userId` est `@unique` : un vendeur ne couvre qu'un routeur à la fois. On conserve quand même `routerId` sur la remise, dénormalisé, pour que l'historique reste lisible après une réaffectation.

**Q4 — Que se passe-t-il quand un vendeur est révoqué ?**

Les confiages sont **historisés, jamais supprimés** (`returnedAt` au lieu d'un `DELETE`). Les remises passées restent valables.

---

## 2.3 L'attribution par fraction de lot — le cœur de la révision

### 2.3.1 Constat bloquant : **l'ordre des tickets d'un lot n'existe pas en base**

Vérifié dans le code, et c'est décisif :

- `voucher.service.ts:441` — les codes sont tirés **au hasard** (`uniqueCodes` → `Set` de codes aléatoires). Aucun ordre lexicographique n'a de sens.
- `voucher.service.ts:447` — tous les tickets d'un lot sont insérés en **un seul `createMany`**. En PostgreSQL, `@default(now())` vaut `CURRENT_TIMESTAMP`, c'est-à-dire l'heure de **début de transaction** : les N lignes portent donc le **même `createdAt`, à la microseconde près**.
- `Voucher` n'a **aucun ordinal** : pas de `seq` (`VoucherBatch` en a un, `Voucher` non), et l'`id` est un UUID v4, donc non ordonnable.
- Conséquence : le `orderBy: { createdAt: 'asc' }` utilisé partout (`voucher.service.ts:591`, `:749`) départage les égalités **arbitrairement**. Deux appels successifs peuvent renvoyer deux ordres différents.
- Et comme le PDF est construit côté mobile (`src/lib/ticketsPdf.ts`) à partir du tableau renvoyé par l'API, **l'ordre d'impression de la liasse n'est reproductible par aucune requête**.

**Donc : « du code X au code Y » ne veut strictement rien dire aujourd'hui.** Une plage de codes est inimplémentable en l'état. C'est le premier coût de cette feature, et il faut le payer avant tout le reste.

### 2.3.2 Ce qu'il faut payer : un ordinal stable

On ajoute `Voucher.seq Int?` — le rang du ticket dans son lot, **1..quantity**, attribué à la génération, et l'API trie désormais par `seq` pour que l'ordre d'impression du PDF **soit** l'ordre de la pile.

- Pour les lots **générés après la migration** : `seq` est renseigné, la pile a un ordre, le découpage est exact.
- Pour les lots **déjà imprimés** : `seq` reste `null`. On **ne le backfille pas** : inventer un ordre pour une liasse déjà imprimée serait un mensonge, et une coupure calculée dessus imputerait les tickets au mauvais vendeur. Un lot `seq = null` n'accepte qu'un **confiage global** (« tout le reste à Koffi »), et l'interface le dit (`cash.legacyBatchNotice`).

C'est une modification de `Voucher`, donc le seul point du schéma qui n'est pas purement additif côté modèles existants. Elle est additive au sens SQL (`ADD COLUMN ... NULL`), sans réécriture de table ni verrou long.

### 2.3.3 Les trois façons de découper, et celle qu'on retient

| Mécanisme | Geste pour l'exploitant | Exactitude | Verdict |
|---|---|---|---|
| **Sélection explicite de tickets** | cocher 50 cases parmi 200 | parfaite | **rejeté** — inutilisable sur un téléphone, au kiosque, à la lumière du jour |
| **Plage de codes** (« du AB12 au CD34 ») | lire et saisir 2 codes à la main | exacte *si* l'ordre est stable | **rejeté comme mécanisme principal** — 2 saisies de codes alphanumériques fautives par nature ; gardé comme outil de **correction** |
| **Quantité prise au sommet de la pile** | taper « 50 » | exacte si la coupure physique suit la pile | **retenu** |

**Mécanisme retenu : la quantité.** L'exploitant choisit le vendeur et tape un nombre. Le système prend les N tickets de plus petit `seq` encore **non confiés** du lot — c'est-à-dire exactement le haut de la pile, ce qu'on coupe physiquement — puis affiche en retour :

```
50 tickets confiés à Koffi N.
du code  A4K2-9QF1   (n° 1)
au code  B7M3-2XD8   (n° 50)
```

Ces deux codes ne sont **pas saisis**, ils sont **restitués**, pour que l'exploitant vérifie d'un coup d'œil contre la liasse qu'il tient. C'est la différence entre une saisie et une confirmation : la seconde est gratuite.

Le bouton « Tout le reste » est le même mécanisme avec `quantité = restant`. **Il n'y a donc pas deux modes**, un simple et un fin : il y a un seul concept — une quantité — dont le cas par défaut, proposé en gros sur l'écran, est « tout le reste ». Un exploitant qui ne coupe jamais ses liasses ne voit jamais la complexité ; celui qui les coupe tape un nombre. **C'est ce que je recommande, et c'est ce qui décide de l'adoption.**

L'outil de **correction par plage** (« en fait Koffi a reçu du code X au code Y ») existe en second rideau, dans le détail du confiage, pour rattraper une coupure faite à l'envers. Il n'est jamais proposé en premier.

### 2.3.4 Réattribution d'un ticket, et ce que devient l'historique

**Règle centrale : un ticket consommé n'est jamais réattribuable.**

- Un ticket **non consommé** (`usedAt = null`) peut être repris et reconfié à volonté : c'est le geste réel de reprendre les invendus pour les donner à quelqu'un d'autre.
- Un ticket **consommé** (`usedAt` non nul) est figé chez le vendeur à qui il était confié au moment de sa consommation. L'interface refuse la bascule et le dit (`cash.errConsumedNotMovable`).

Cette règle a une conséquence heureuse : **l'imputation n'a pas besoin d'être datée.** Pas de table de versions, pas de « qui détenait ce ticket le 3 décembre ». Un simple pointeur courant sur le ticket suffit, puisqu'il ne peut plus bouger une fois que la valeur est née. C'est ce qui garde le modèle petit.

L'historique des **gestes** est conservé à part : chaque confiage et chaque reprise est une ligne `VendorTicketHandout` avec `handedAt` / `returnedAt`, jamais supprimée, consultable dans le détail du vendeur. Et de toute façon, une remise enregistrée fige son `expectedXof` : rouvrir un reçu passé affiche toujours le même montant.

### 2.3.5 Les tickets confiés à personne

Un ticket dont le pointeur est `null` appartient au **stock de l'exploitant**. Ils doivent rester visibles, sinon rien ne tombe juste :

- dans l'écran du lot : « 200 tickets · 50 chez Koffi · 30 chez Awa · **120 non confiés** » ;
- dans l'écran Caisse, une carte distincte, hors du bloc des vendeurs : « **Non confiés** — 18 tickets consommés · 9 000 F ». Ce sont les ventes faites par l'exploitant lui-même, ou depuis un lot jamais distribué.

Invariant que l'interface doit pouvoir vérifier, et que les tests unitaires vérifieront :

```
CA du routeur sur la période
  = Σ attendu des vendeurs
  + consommé non confié
  + ventes du portail Mobile Money (generationType = AUTO, exclues des vendeurs)
```

Si cette égalité casse, c'est un bug, pas une fraude.

---

## 3. L'écart : définition exacte, et ce qu'il vaut

### 3.1 Formule (inchangée)

```
écart = valeurAttendue + ajustement − montantRemis
```

`valeurAttendue` = somme de la valeur des tickets **confiés au vendeur** et **consommés** dans la période. Écart positif = il manque de l'argent au regard des tickets consommés ; négatif = le vendeur a remis plus que la valeur observée (cas normal : des tickets vendus ne sont pas encore grattés).

Le prix unitaire est celui que la plateforme utilise déjà : `Voucher.priceXofAtActivation` si présent, sinon `Plan.priceXof` courant avec la provenance `ESTIMATED_FROM_CURRENT_PLAN_PRICE`. **La logique de `revenue.service.ts` (`valueLine`) est réutilisée**, pas réécrite, pour que la caisse et le rapport de ventes ne se contredisent jamais.

### 3.2 Quels tickets entrent dans l'attendu (validé, inchangé)

| Statut | `usedAt` | Compté ? | Pourquoi |
|---|---|---|---|
| `GENERATED` | `null` | **Non** | jamais activé : encore en liasse, ou vendu mais pas gratté. Aucune preuve de vente. |
| `ACTIVE` | non nul | **Oui** | le client s'est connecté : le ticket est sorti de la liasse. |
| `USED` | non nul | **Oui** | consommé jusqu'au bout. |
| `EXPIRED` | non nul | **Oui** | activé puis expiré : il a servi. |
| `EXPIRED` | `null` | **Non** | périmé sans activation. |
| `REVOKED` | tout | **Non** | annulé par l'exploitant. |

Filtre effectif : **ticket confié au vendeur, `usedAt` non nul et dans la période, statut ≠ `REVOKED`**.

Le piège « en cours » est traité comme suit : un ticket `ACTIVE` est **compté**. Un ticket activé est forcément sorti de la liasse ; en cours ou terminé ne change rien au fait qu'un client l'a eu en main. La seule imprécision que cela introduit est le ticket que le vendeur active lui-même pour tester ou offrir — d'où le champ « ajustement » motivé (§7).

Conformément à l'arbitrage A4, `EXPIRED` avec `usedAt` est compté alors que `revenue.service.ts` ne retient que `ACTIVE` et `USED` : la caisse est donc **très légèrement plus large** que le rapport de ventes, et **l'écran le dit explicitement** (`cash.widerThanSalesNotice`).

### 3.3 La marge d'erreur est-elle meilleure ou pire qu'avec le lot entier ? — **Meilleure, sauf sur un point neuf**

**Meilleure, et nettement.** Avec le lot entier, l'attendu d'un vendeur incluait des tickets qu'il n'avait jamais eus en main : ceux restés chez l'exploitant, ceux donnés à un collègue. Sur un lot partagé à trois, l'écart affiché était un pur artefact. Le découpage fin supprime cette erreur-là complètement : l'attendu ne contient plus que des tickets réellement confiés à la personne.

**Inchangée** sur la seule erreur structurelle, le décalage vente / activation. Un ticket vendu lundi et gratté jeudi fait un écart négatif lundi puis positif jeudi. Donc, exactement comme avant :

1. **L'écart d'une seule remise ne vaut rien** pris isolément.
2. **L'écart cumulé depuis le premier confiage converge** : le décalage s'annule, le manque persiste. L'écran met le **cumul** en avant, la remise du jour en second.
3. Le **stock restant** (tickets confiés non encore consommés) est affiché en permanence : c'est lui qui explique les écarts négatifs.
4. La part valorisée à un prix approché est signalée : « montant approché pour N tickets ».

**Une erreur nouvelle apparaît, et il faut l'assumer : la coupure logique peut ne pas correspondre à la coupure physique.** Si le système prend les n° 1 à 50 et que l'exploitant a tendu le bas de la pile, 50 tickets sont imputés à la mauvaise personne — et comme ils seront consommés par des clients réels, l'écart d'un vendeur gonfle pendant que l'autre devient négatif. C'est pour cette raison précise que :

- les codes de début et de fin sont **restitués à l'écran** après chaque confiage, pour vérification immédiate contre la liasse ;
- la **correction par plage** existe ;
- l'encart « un écart n'est pas une accusation » cite désormais aussi « une liasse coupée dans l'autre sens » parmi les causes possibles.

Et pour les lots antérieurs à la migration (`seq = null`), on ne découpe pas du tout : la marge d'erreur y resterait celle du lot entier, on préfère ne rien promettre.

### 3.4 Ce que l'écart peut dire, et ce qu'il ne peut pas dire

**Il peut dire :** sur la durée, combien d'argent manque au regard des tickets confiés à cette personne et réellement consommés. Un manque répété, chiffré, daté.

**Il ne peut pas dire :**

- *pourquoi* il manque : ticket offert, impayé, erreur de comptage, ticket perdu, liasse coupée à l'envers, mauvaise saisie de la remise — et oui, détournement. L'écart ne les distingue pas ;
- *qui* a pris l'argent : plusieurs personnes peuvent toucher une liasse confiée à une seule ;
- ce qui se vend hors tickets confiés : stock de l'exploitant, portail Mobile Money (`generationType = AUTO`). Ces flux sont **exclus** de l'attendu du vendeur et affichés à part ;
- un ticket vendu et jamais gratté : il restera indéfiniment hors de l'attendu.

C'est pour cela que **l'interface n'accuse jamais** : elle affiche un nombre et une liste de causes possibles (§7).

---

## 4. Schéma Prisma

> ⚠️ Coordination : `agent/momo-portal-finish` modifie déjà `backend/prisma/schema.prisma`. Les deux nouveaux modèles et l'enum sont **en fin de fichier**, dans un bloc contigu. Les seules touches aux modèles existants sont : les relations inverses (une ligne chacune) et **`Voucher.seq` + `Voucher.handoutId`**, détaillés en 4.3.

### 4.1 Nouveaux modèles

```prisma
enum CashRemittanceStatus {
  RECORDED
  CANCELLED // annulée (erreur de saisie), conservée pour l'historique
}

/// Un geste : « j'ai confié N tickets de ce lot à ce vendeur ».
/// Historisé, jamais supprimé. Les tickets concernés pointent dessus.
model VendorTicketHandout {
  id           String    @id @default(uuid())
  tenantId     String
  tenant       Tenant    @relation(fields: [tenantId], references: [id])
  batchId      String
  batch        VoucherBatch @relation(fields: [batchId], references: [id])
  vendorId     String    // User, rôle TICKET_VERIFIER
  vendor       User      @relation("VendorTicketHandoutVendor", fields: [vendorId], references: [id])
  routerId     String    // dénormalisé : routeur du lot au moment du confiage
  router       Router    @relation(fields: [routerId], references: [id])
  /// Ce qui a été confié, tel que saisi puis restitué à l'écran.
  quantity     Int
  seqFrom      Int?      // null pour un lot legacy (seq absent)
  seqTo        Int?
  codeFrom     String?   // snapshot d'affichage, pour la vérification contre la liasse
  codeTo       String?
  handedById   String
  handedBy     User      @relation("VendorTicketHandoutCreator", fields: [handedById], references: [id])
  handedAt     DateTime  @default(now())
  returnedAt   DateTime? // invendus repris
  vouchers     Voucher[] @relation("VoucherHandout")
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt

  @@index([tenantId])
  @@index([tenantId, vendorId, handedAt])
  @@index([batchId])
}

/// Argent remis par un vendeur. Clôt la période ouverte pour (vendeur, routeur).
model CashRemittance {
  id              String   @id @default(uuid())
  tenantId        String
  tenant          Tenant   @relation(fields: [tenantId], references: [id])
  vendorId        String
  vendor          User     @relation("CashRemittanceVendor", fields: [vendorId], references: [id])
  routerId        String
  router          Router   @relation(fields: [routerId], references: [id])
  periodStart     DateTime
  periodEnd       DateTime
  amountXof       Int
  /// Snapshots figés à la saisie : un reçu passé n'change plus.
  expectedXof     Int
  adjustmentXof   Int      @default(0)
  adjustmentNote  String?
  estimatedCount  Int      @default(0) // tickets valorisés à un prix approché
  ticketCount     Int      @default(0) // tickets consommés comptés dans expectedXof
  note            String?
  status          CashRemittanceStatus @default(RECORDED)
  recordedById    String
  recordedBy      User     @relation("CashRemittanceRecorder", fields: [recordedById], references: [id])
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt

  @@index([tenantId])
  @@index([tenantId, vendorId, periodEnd])
  @@index([routerId])
  @@unique([tenantId, vendorId, routerId, periodEnd])
}
```

`ecartXof` n'est **pas** stocké : il vaut `expectedXof + adjustmentXof − amountXof`. On ne stocke jamais une valeur recalculable.

### 4.2 Pourquoi les snapshots

Sans `expectedXof` figé, rouvrir la remise de la semaine dernière afficherait un montant différent chaque jour, puisque des tickets de cette période continuent de s'activer. Un reçu de caisse doit être immuable. L'écran **cumulé**, lui, est recalculé en direct, et c'est normal.

### 4.3 Modifications des modèles existants

**Sur `Voucher` — deux colonnes, c'est le prix de l'attribution fine :**

```prisma
  /// Rang du ticket dans son lot (1..quantity), attribué à la génération.
  /// Donne l'ordre de la pile : le PDF est imprimé dans cet ordre.
  /// NULL pour les lots générés avant cette migration — ces lots-là
  /// n'acceptent qu'un confiage global, jamais un découpage.
  seq        Int?
  /// Confiage courant. NULL = stock de l'exploitant.
  /// Ne peut plus changer une fois le ticket consommé (usedAt non nul).
  handoutId  String?
  handout    VendorTicketHandout? @relation("VoucherHandout", fields: [handoutId], references: [id])

  @@index([handoutId])
  @@index([batchId, seq])
```

`handoutId` sur le ticket, plutôt qu'une plage dans le confiage : la requête d'écart devient un simple `where handoutId in (...)` indexé, la reprise d'invendus un `updateMany`, et le découpage reste exact même après plusieurs coupures successives. Une plage `seqFrom`/`seqTo` seule se fragmenterait dès la deuxième reprise.

**Relations inverses (une ligne chacune, en fin de bloc) :**

- `Tenant` : `vendorTicketHandouts`, `cashRemittances`
- `User` : `vendorTicketHandouts`, `vendorTicketHandoutsCreated`, `cashRemittances`, `cashRemittancesRecorded`
- `Router` : `vendorTicketHandouts`, `cashRemittances`
- `VoucherBatch` : `vendorHandouts VendorTicketHandout[]`

Aucun renommage, aucun changement de type : le conflit avec `agent/momo-portal-finish` reste trivial à résoudre.

### 4.4 Migration

`backend/prisma/migrations/20261216090000_caisse_rapprochement/migration.sql` — horodatage postérieur au 15 décembre 2026.
Contenu : un `CREATE TYPE`, deux `CREATE TABLE`, `ALTER TABLE "Voucher" ADD COLUMN "seq" INTEGER` et `ADD COLUMN "handoutId" TEXT` (tous deux `NULL`, donc sans réécriture de table ni verrou long), les index, aucune opération destructive, **aucun backfill**.

### 4.5 Un point de code existant à toucher

`voucher.service.ts` doit renseigner `seq` à la génération (`codes.map((code, i) => ({ ..., seq: i + 1 }))`) et trier par `seq` dans les lectures qui alimentent le PDF (`:591`, `:749`). C'est une modification du module `vouchers`, hors de la liste des répertoires interdits, mais c'est le seul endroit où cette feature touche du code de production existant. **Sans elle, l'ordre de la pile n'existe pas et tout le §2.3 s'écroule.**

---

## 5. Endpoints et autorisations

Module : `backend/src/modules/vendor-cash/`. Tous sous JWT + `TenantGuard` + `RolesGuard`, validation Zod à la frontière.

| Méthode | Route | Rôles | Objet |
|---|---|---|---|
| `POST` | `/vouchers/batches/:batchId/handouts` | OWNER, ADMIN | confie `quantity` tickets (ou tout le reste) à un vendeur ; renvoie `codeFrom`/`codeTo`. Header `Idempotency-Key`, comme la génération de lots |
| `PATCH` | `/vendor-cash/handouts/:id` | OWNER, ADMIN | correction par plage de codes (second rideau) |
| `POST` | `/vendor-cash/handouts/:id/return` | OWNER, ADMIN | reprend les invendus ; refuse les tickets consommés |
| `GET` | `/vouchers/batches/:batchId/handouts` | OWNER, ADMIN | répartition du lot, dont les non confiés |
| `GET` | `/vendor-cash/summary` | OWNER, ADMIN | tous les vendeurs + la carte « non confiés » |
| `GET` | `/vendor-cash/vendors/:vendorId` | OWNER, ADMIN | détail : période ouverte, tickets détenus, stock restant, historique |
| `POST` | `/vendor-cash/vendors/:vendorId/remittances` | OWNER, ADMIN | enregistre une remise et clôt la période (`Idempotency-Key`) |
| `POST` | `/vendor-cash/remittances/:id/cancel` | **OWNER seul** | annule une remise mal saisie (`CANCELLED`, jamais de `DELETE`) |

Règles :

- **`SUPER_ADMIN` ne voit rien** : donnée commerciale du tenant, pas de la supervision plateforme. Aucun endpoint hors tenant.
- **`MEMBER` ne voit rien** : opérateur technique, pas le patron. L'écart d'une personne ne circule pas dans l'équipe.
- **`TICKET_VERIFIER` : aucun endpoint.** Arbitrage A3 tranché, le vendeur ne voit pas son écart en v1. `GET /vendor-cash/me` n'est pas livré.
- Le confiage exige que le vendeur soit affecté au routeur du lot (`TicketVerifierAssignment`), sinon 422.
- Prise de tickets sous transaction, avec verrou sur les lignes sélectionnées : deux confiages simultanés ne peuvent pas prendre les mêmes tickets.
- Chaque écriture produit une ligne `AuditLog`.

---

## 6. Écrans mobiles — wireframe textuel

### 6.1 Accroches dans la navigation existante

- `app/(tabs)/account.tsx:718` pousse déjà vers `/vendeurs` — inchangé.
- `app/vendeurs.tsx` : **deux onglets en tête**, « Équipe » (l'existant, intact) et « Caisse » (nouveau).
- `app/caisse-vendeur.tsx` (nouveau) — détail d'un vendeur.
- `app/remise-caisse.tsx` (nouveau) — saisie d'une remise.
- `app/confier-tickets.tsx` (nouveau) — confiage depuis un lot.
- `app/lot-tickets.tsx` : **un bloc de répartition** ajouté, rien d'autre.

### 6.2 `lot-tickets.tsx` — le bloc ajouté

```
│  RÉPARTITION                              │
│  200 tickets                              │
│   • Koffi N.    50   n° 1 → 50            │
│   • Awa D.      30   n° 51 → 80           │
│   • Non confiés 120                       │
│                                           │
│  [       Confier des tickets        ]     │
```

Pour un lot antérieur à la migration :
```
│  RÉPARTITION                              │
│  200 tickets · non confiés                │
│  ⓘ Ce lot a été imprimé avant la mise à   │
│    jour : l'ordre des tickets n'est pas   │
│    connu. Il peut être confié en entier,  │
│    mais pas découpé.                      │
│  [    Confier tout le lot    ]            │
```

### 6.3 `confier-tickets.tsx` — la saisie, trois gestes

```
┌──────────────────────────────────────────┐
│ ←   Confier des tickets                  │
├──────────────────────────────────────────┤
│  Lot #214 · Forfait 1 jour                │
│  120 tickets non confiés                  │
│                                          │
│  À qui ?                                 │
│   ( ) Koffi N.                           │
│   (•) Awa D.                             │
│   ( ) Moussa K.                          │
│                                          │
│  Combien ?                               │
│  [  Tout le reste (120)  ]  ← par défaut │
│  ┌────────────────────────────────┐      │
│  │ 50                             │      │
│  └────────────────────────────────┘      │
│  Les tickets sont pris dans l'ordre de   │
│  la liasse, en partant du dessus.        │
│                                          │
│  [        Confier        ]               │
└──────────────────────────────────────────┘
```

Puis, en retour — **une confirmation, pas une saisie** :

```
┌──────────────────────────────────────────┐
│  ✓ 50 tickets confiés à Awa D.           │
│                                          │
│  du code   A4K2-9QF1      (n° 1)         │
│  au code   B7M3-2XD8      (n° 50)        │
│                                          │
│  Vérifiez que la liasse remise commence  │
│  et finit bien par ces deux codes.       │
│                                          │
│  [ C'est bon ]   [ Corriger la plage ]   │
└──────────────────────────────────────────┘
```

### 6.4 `vendeurs.tsx` → onglet « Caisse »

```
┌──────────────────────────────────────────┐
│ ←   Vendeurs                             │
├──────────────────────────────────────────┤
│  [ Équipe ]  [ Caisse ]                  │
├──────────────────────────────────────────┤
│  Kiosque Jambo · 3 vendeurs              │
│                                          │
│  ┌────────────────────────────────────┐  │
│  │ Koffi N.                      →    │  │
│  │ Attendu depuis le 2 déc.           │  │
│  │ 68 500 F                           │  │
│  │ Remis  54 000 F                    │  │
│  │ ───────────────────────────────    │  │
│  │ Écart cumulé      14 500 F   ⬤     │  │  pastille ambre, sobre
│  │ 120 tickets encore en liasse       │  │
│  └────────────────────────────────────┘  │
│  ┌────────────────────────────────────┐  │
│  │ Awa D.                        →    │  │
│  │ Attendu 31 000 F · Remis 33 000 F  │  │
│  │ Écart cumulé    −2 000 F     ⬤     │  │  pastille neutre
│  │ Dernier versement il y a 2 jours   │  │
│  └────────────────────────────────────┘  │
│  ┌────────────────────────────────────┐  │
│  │ Moussa K.                          │  │
│  │ Aucun ticket confié                │  │
│  └────────────────────────────────────┘  │
├──────────────────────────────────────────┤
│  ┌────────────────────────────────────┐  │
│  │ Non confiés                        │  │
│  │ 18 tickets consommés · 9 000 F     │  │
│  │ Tickets vendus hors vendeur.       │  │
│  └────────────────────────────────────┘  │
└──────────────────────────────────────────┘
```

Pas de rouge, pas d'icône d'alerte, pas de tri du pire au meilleur. Tri par nom. L'écart est un nombre, pas un verdict.

### 6.5 `caisse-vendeur.tsx` — détail

```
┌──────────────────────────────────────────┐
│ ←   Koffi N.                             │
├──────────────────────────────────────────┤
│  PÉRIODE EN COURS                        │
│  Depuis le 2 déc. · 13 jours             │
│  Tickets consommés        68 500 F       │
│  148 tickets · dont 6 encore actifs      │
│  Déjà remis sur la période     0 F       │
│  ───────────────────────────────────     │
│  À rapprocher             68 500 F       │
│                                          │
│  ⓘ 12 tickets valorisés à un prix        │
│    approché (forfait modifié depuis).    │
│                                          │
│  [   Enregistrer une remise   ]          │
├──────────────────────────────────────────┤
│  TICKETS CONFIÉS                          │
│  Lot #214 · 1 jour · n° 1 → 50           │
│    46 vendus · 4 encore en liasse        │
│  Lot #219 · 3 h · n° 1 → 100             │
│    96 vendus · 4 encore en liasse        │
│  [ Confier d'autres tickets ]            │
│  [ Reprendre les invendus ]              │
├──────────────────────────────────────────┤
│  HISTORIQUE DES REMISES                   │
│  12 déc.  remis 54 000 F                 │
│           attendu 58 000 F               │
│           écart 4 000 F                  │
│           « 2 tickets offerts promo »    │
│  28 nov.  remis 61 000 F · écart 0       │
│  ───────────────────────────────────     │
│  Écart cumulé depuis le 14 nov. 14 500 F │
│                                          │
│  ⓘ Pourquoi un écart ?                   │
│    Un écart n'est pas une accusation.    │
│    Il vient souvent d'un ticket offert,  │
│    d'un client qui n'a pas encore gratté │
│    son code, d'un impayé, d'une liasse   │
│    coupée dans l'autre sens ou d'une     │
│    erreur de comptage.                   │
└──────────────────────────────────────────┘
```

### 6.6 `remise-caisse.tsx` — saisie

```
┌──────────────────────────────────────────┐
│ ←   Remise de Koffi N.                   │
├──────────────────────────────────────────┤
│  Période   2 déc. → aujourd'hui          │
│  Tickets consommés        68 500 F       │
│                                          │
│  Montant remis                           │
│  ┌────────────────────────────────┐      │
│  │ 54 000                     F   │      │
│  └────────────────────────────────┘      │
│  Ajustement (facultatif)                 │
│  ┌────────────────────────────────┐      │
│  │ −2 000                     F   │      │
│  └────────────────────────────────┘      │
│  Motif                                   │
│  ┌────────────────────────────────┐      │
│  │ 2 tickets offerts (promo)      │      │
│  └────────────────────────────────┘      │
│  ───────────────────────────────────     │
│  Écart constaté           12 500 F       │
│                                          │
│  Cette remise clôt la période. Elle      │
│  restera consultable dans l'historique.  │
│                                          │
│  [   Enregistrer la remise   ]           │
└──────────────────────────────────────────┘
```

---

## 7. Copywriting français complet

Ton : sobre, factuel, descriptif. **On affiche un écart, on n'accuse personne.** Les mots « vol », « fraude », « voleur », « détournement », « suspect », « triche », « malhonnête » n'apparaissent nulle part : ni dans l'interface, ni dans les erreurs, ni dans les notifications.

### Titres et navigation
| Clé | Texte |
|---|---|
| `cash.tabTeam` | Équipe |
| `cash.tabCash` | Caisse |
| `cash.vendorTitle` | Caisse du vendeur |
| `cash.remittanceTitle` | Remise de {{name}} |
| `cash.handoutTitle` | Confier des tickets |

### Liste des vendeurs
| Clé | Texte |
|---|---|
| `cash.expectedSince` | Attendu depuis le {{date}} |
| `cash.expected` | Tickets consommés |
| `cash.handedOverAmount` | Remis |
| `cash.gapCumulative` | Écart cumulé |
| `cash.gapNone` | Aucun écart |
| `cash.stockRemaining` | {{count}} tickets encore en liasse |
| `cash.noTicketsHandedOut` | Aucun ticket confié |
| `cash.lastRemittance` | Dernier versement {{ago}} |
| `cash.unassignedTitle` | Non confiés |
| `cash.unassignedBody` | {{count}} tickets consommés · {{amount}} |
| `cash.unassignedHint` | Tickets vendus hors vendeur. |
| `cash.emptyTeam` | Aucun vendeur pour le moment. Créez un vendeur dans l'onglet Équipe. |

### Répartition d'un lot
| Clé | Texte |
|---|---|
| `cash.distribution` | Répartition |
| `cash.distributionLine` | {{name}} · {{count}} · n° {{from}} → {{to}} |
| `cash.distributionUnassigned` | Non confiés · {{count}} |
| `cash.handOut` | Confier des tickets |
| `cash.handOutWholeBatch` | Confier tout le lot |
| `cash.legacyBatchNotice` | Ce lot a été imprimé avant la mise à jour : l'ordre des tickets n'est pas connu. Il peut être confié en entier, mais pas découpé. |

### Confiage
| Clé | Texte |
|---|---|
| `cash.handoutWho` | À qui ? |
| `cash.handoutHowMany` | Combien ? |
| `cash.handoutAllRemaining` | Tout le reste ({{count}}) |
| `cash.handoutOrderHint` | Les tickets sont pris dans l'ordre de la liasse, en partant du dessus. |
| `cash.handoutRemaining` | {{count}} tickets non confiés |
| `cash.handoutConfirmTitle` | {{count}} tickets confiés à {{name}} |
| `cash.handoutFromCode` | du code {{code}} (n° {{seq}}) |
| `cash.handoutToCode` | au code {{code}} (n° {{seq}}) |
| `cash.handoutVerify` | Vérifiez que la liasse remise commence et finit bien par ces deux codes. |
| `cash.handoutOk` | C'est bon |
| `cash.handoutFixRange` | Corriger la plage |
| `cash.handoutFixRangeHelp` | Indiquez le premier et le dernier code réellement remis. |
| `cash.ticketsHandedOut` | Tickets confiés |
| `cash.handoutMore` | Confier d'autres tickets |
| `cash.returnUnsold` | Reprendre les invendus |
| `cash.returnUnsoldConfirm` | Reprendre les {{count}} tickets non vendus de {{name}} ? Les tickets déjà utilisés restent à son nom. |

### Les textes d'explication — les plus importants
| Clé | Texte |
|---|---|
| `cash.gapExplainTitle` | Pourquoi un écart ? |
| `cash.gapExplainBody` | Un écart n'est pas une accusation. Il vient souvent d'un ticket offert, d'un client qui n'a pas encore gratté son code, d'un impayé, d'une liasse coupée dans l'autre sens ou d'une erreur de comptage. Comparez plusieurs périodes avant de conclure. |
| `cash.gapNegativeHint` | Le vendeur a remis plus que la valeur des tickets déjà consommés. C'est courant : des tickets vendus n'ont pas encore été utilisés. |
| `cash.delayNotice` | Un ticket vendu aujourd'hui peut n'être utilisé que dans plusieurs jours. L'écart d'une seule remise n'est pas significatif ; c'est l'écart cumulé qui compte. |
| `cash.widerThanSalesNotice` | La caisse compte aussi les tickets activés puis expirés. Le total peut donc dépasser légèrement celui du rapport de ventes. |
| `cash.estimatedPrices` | {{count}} tickets valorisés à un prix approché (le forfait a été modifié depuis). |

### Saisie d'une remise
| Clé | Texte |
|---|---|
| `cash.currentPeriod` | Période en cours |
| `cash.periodSince` | Depuis le {{date}} · {{days}} jours |
| `cash.consumedCount` | {{count}} tickets · dont {{active}} encore actifs |
| `cash.alreadyHandedOver` | Déjà remis sur la période |
| `cash.toReconcile` | À rapprocher |
| `cash.amountLabel` | Montant remis |
| `cash.amountPlaceholder` | 0 |
| `cash.adjustmentLabel` | Ajustement (facultatif) |
| `cash.adjustmentHelp` | Tickets offerts, impayé accepté, remise commerciale. |
| `cash.adjustmentNoteLabel` | Motif |
| `cash.adjustmentNotePlaceholder` | Ex. : 2 tickets offerts (promo) |
| `cash.observedGap` | Écart constaté |
| `cash.closesPeriod` | Cette remise clôt la période. Elle restera consultable dans l'historique. |
| `cash.submit` | Enregistrer la remise |
| `cash.history` | Historique des remises |
| `cash.cancelRemittance` | Annuler cette remise |
| `cash.cancelConfirm` | Annuler la remise du {{date}} ? Elle restera visible dans l'historique, marquée annulée. |
| `cash.cancelledBadge` | Annulée |

### Erreurs
| Clé | Texte |
|---|---|
| `cash.errAmountInvalid` | Saisissez un montant en francs, sans décimales. |
| `cash.errAmountTooLarge` | Ce montant dépasse la limite autorisée. |
| `cash.errNoteRequired` | Indiquez un motif pour l'ajustement. |
| `cash.errQuantityInvalid` | Saisissez un nombre de tickets. |
| `cash.errQuantityTooLarge` | Il ne reste que {{count}} tickets non confiés dans ce lot. |
| `cash.errNoOpenPeriod` | Aucune période ouverte pour ce vendeur. Confiez-lui d'abord des tickets. |
| `cash.errVendorNotOnRouter` | Ce vendeur n'est pas affecté au routeur de ce lot. |
| `cash.errConsumedNotMovable` | {{count}} de ces tickets ont déjà été utilisés : ils restent au nom de {{name}}. |
| `cash.errRangeUnknown` | Ce code n'appartient pas à ce lot. |
| `cash.errRangeOverlap` | Cette plage contient des tickets déjà confiés à quelqu'un d'autre. |
| `cash.errLegacyBatchSplit` | L'ordre des tickets de ce lot n'est pas connu : il ne peut pas être découpé. |
| `cash.errLoad` | Impossible de charger la caisse. Vérifiez la connexion. |
| `cash.errSave` | L'enregistrement a échoué. Réessayez. |
| `cash.errUncertain` | L'opération a peut-être été enregistrée. Vérifiez l'historique avant de ressaisir. |

Emplacement autorisé (arbitrage A1, tranché) : **bloc `cash.*` ajouté en toute fin** de `mobile/src/i18n/locales/fr.json` et `en.json`, et rien d'autre dans ces fichiers, pour que le conflit avec la branche haoussa/arabe reste trivial.

---

## 8. Ce que la v1 ne fera pas

- **Pas de backfill de `seq`** sur les lots déjà imprimés : ils ne sont pas découpables, seulement confiables en entier.
- **Pas de sélection explicite de tickets** à cocher, ni de scan du code au moment de la vente.
- **Pas de rapprochement automatique Mobile Money** : les ventes du portail (`generationType = AUTO`, `TicketOrder`) sont exclues de l'attendu des vendeurs et affichées à part.
- **Pas de saisie par le vendeur**, ni de flux « le vendeur déclare, l'exploitant confirme ».
- **Pas de visibilité de l'écart par le vendeur** (A3).
- **Pas de commission ni de rémunération** calculée depuis l'écart.
- **Pas de notification ni d'alerte de seuil** (« écart supérieur à X »). Pousser une alerte sur une personne, c'est accuser ; on attend du recul terrain.
- **Pas d'écran console web** (`web/`) : l'exploitant de kiosque est sur mobile. v2.
- **Pas d'export PDF / reçu imprimable** de la remise.
- **Pas de rapprochement multi-routeurs** pour un même vendeur : `TicketVerifierAssignment.userId` est `@unique`, et on ne le change pas.
- **Pas de gestion de devise** : XOF entier, comme partout ailleurs.

---

## 9. Ce que ça coûte, franchement

1. **Une colonne `seq` sur `Voucher` et un changement d'ordre de tri dans `voucher.service.ts`.** Sans ça, rien n'est possible : l'ordre de la pile n'existe pas aujourd'hui. C'est la dépense incompressible.
2. **Une colonne `handoutId` sur `Voucher`.** Deux colonnes sur la table la plus volumineuse du schéma, toutes deux `NULL`, donc sans réécriture ni verrou — mais deux colonnes quand même.
3. **Un conflit un peu plus large avec `agent/momo-portal-finish`**, puisqu'on touche maintenant le bloc `Voucher` et plus seulement la fin du fichier.
4. **Une classe d'erreur nouvelle** : la coupure physique qui ne suit pas la coupure logique (§3.3). Atténuée par la restitution des codes de début/fin et la correction par plage, pas supprimée.
5. **Les lots déjà imprimés restent grossiers.** Pendant quelques semaines, le temps que le stock tourne, une partie du parc ne bénéficie pas du découpage.
6. **Un écran de plus** (`confier-tickets.tsx`) et un bloc dans `lot-tickets.tsx`.

Ce que ça ne coûte pas : la simplicité de saisie. Trois gestes — qui, combien, confier — avec « tout le reste » pré-rempli. Un exploitant qui ne coupe jamais ses liasses ne voit jamais le découpage.

---

## 10. Arbitrages restants

**A2-bis — La prise se fait-elle au sommet de la pile, dans l'ordre d'impression ?** Toute la conception en dépend. Si en pratique l'exploitant pioche au milieu de la liasse ou la mélange, il n'y a plus d'ordre du tout, et la seule issue honnête serait de revenir à la quantité **sans** plage de codes : on compterait « 50 tickets confiés » sans savoir lesquels, ce qui rendrait l'attendu incalculable. **À confirmer avec le premier client.**

**A6 — Confiage de plusieurs lots en un geste ?** Un vendeur reçoit souvent des tickets de deux forfaits en même temps. En v1, c'est deux confiages successifs. Acceptable, ou faut-il un écran « servir un vendeur » multi-lots dès la v1 ?

**A7 — Que fait-on d'un confiage dont les tickets sont tous consommés ?** Il reste listé dans « Tickets confiés » avec « 0 encore en liasse », ou il disparaît de la liste active pour aller dans l'historique ? Je propose qu'il disparaisse après 30 jours sans activité, pour que l'écran reste lisible.

*Arbitrages déjà tranchés par le fondateur : A1 autorisé (bloc `cash.*` en fin de fichier) · A3 non en v1 · A4 comptage conservé, avec mention explicite à l'écran · A5 annulation réservée au propriétaire.*

---

## 11. Plan de la phase 2, si feu vert

1. Migration `20261216090000_caisse_rapprochement` + ajouts Prisma.
2. `voucher.service.ts` : `seq` à la génération, tri par `seq` dans les lectures qui alimentent le PDF.
3. Module `backend/src/modules/vendor-cash/` : service, contrôleur, DTO Zod.
4. Tests unitaires **obligatoires** sur :
   - le calcul de l'écart, statut par statut, bornes de période incluses/exclues, prix estimés ;
   - la prise de tickets : ordre `seq`, quantité supérieure au restant, concurrence de deux confiages ;
   - la reprise d'invendus : refus des tickets consommés ;
   - l'invariant du §2.3.5 (CA routeur = Σ vendeurs + non confiés + portail) ;
   - les autorisations, rôle par rôle, dont l'isolation tenant et le refus de `SUPER_ADMIN`, `MEMBER` et `TICKET_VERIFIER`.
5. Écrans `confier-tickets.tsx`, `caisse-vendeur.tsx`, `remise-caisse.tsx`, onglet dans `vendeurs.tsx`, bloc dans `lot-tickets.tsx`, clés `cash.*` en fin de `fr.json` / `en.json`.
6. `npm run typecheck` et `npm test` exécutés réellement, résultats rapportés **échecs compris**.

---

## 12. État de l'implémentation (révision 3)

### Livré

| Élément | Emplacement |
|---|---|
| Ordre de la pile | `Voucher.seq`, posé dans `voucher.service.ts` à la génération ; tri `[{ seq: 'asc' }, { createdAt: 'asc' }]` sur les deux lectures qui alimentent le PDF |
| Confiage | `VendorTicketHandout` + `Voucher.handoutId` |
| Remise | `CashRemittance` (+ `CashRemittanceStatus`) |
| Migration | `backend/prisma/migrations/20261216090000_caisse_rapprochement/` |
| Calcul de l'écart | `backend/src/modules/vendor-cash/vendor-cash.gap.ts` (pur) |
| Prise au sommet de la pile | `backend/src/modules/vendor-cash/vendor-cash.pick.ts` (pur) |
| Autorisations | `backend/src/modules/vendor-cash/vendor-cash.authz.ts` (pur) |
| Service / contrôleur | `vendor-cash.service.ts`, `vendor-cash.controller.ts` |
| Écrans | `mobile/app/confier-tickets.tsx`, `caisse-vendeur.tsx`, `remise-caisse.tsx` |
| Accroches | onglet « Caisse » dans `mobile/app/vendeurs.tsx`, bloc Répartition dans `mobile/app/lot-tickets.tsx` |
| Logique d'écran | `mobile/src/lib/vendorCash.ts` (pur) |
| Copy | bloc `cash.*` en fin de `mobile/src/i18n/locales/{fr,en}.json` (92 clés, les deux langues alignées) |

### Écarts assumés entre conception et code

- **`GET /vendor-cash/me` n'existe pas** : arbitrage A3 tranché, le vendeur ne voit pas son écart. `TICKET_VERIFIER` n'a aucune route.
- **`SUPER_ADMIN` est refusé dans le service, pas seulement par le guard** : `RolesGuard` laisse passer `SUPER_ADMIN` sur toute route (hiérarchie plateforme). Le refus explicite vit dans `assertCanReadCash`.
- **L'invariant du §2.3.5 n'est pas un test automatisé de bout en bout** : la carte « Non confiés » le rend vérifiable à l'œil dans l'écran Caisse, et `computeExpected` est testé statut par statut, mais aucun test ne rejoue « CA routeur = Σ vendeurs + non confiés + portail » sur une base réelle. À faire en e2e.
- **Les lots importés** (`voucher-import.service.ts`, tickets déjà présents sur le routeur) restent à `seq = NULL`, au même titre que les lots antérieurs à la migration : ils n'ont jamais été imprimés par MikroLan, donc aucun ordre physique n'existe. Confiage global uniquement.

### Ce qui reste à valider avec un vrai client

1. **A2-bis — la coupure suit-elle le dessus de la pile ?** Toute la justesse de l'imputation repose sur cette hypothèse, documentée dans `vendor-cash.pick.ts` et `confier-tickets.tsx`. Le garde-fou livré est un écran de vérification obligatoire : après chaque confiage, les codes de début et de fin sont restitués avec la consigne de les comparer à la liasse, et l'écran ne rend la main que sur « C'est bon » ou « Corriger la plage ». Si le terrain montre que les liasses sont mélangées, le découpage perd son sens et il faudra revenir à une quantité sans plage.
2. **Le coût de saisie réel** : trois gestes (qui, combien, confier) avec « Tout le reste » pré-rempli. À confirmer au kiosque, c'est ce qui décide de l'adoption.
3. **La lisibilité de l'écart** pour un exploitant qui découvre la notion : l'encart « un écart n'est pas une accusation » est permanent et non repliable, mais seul l'usage dira s'il suffit.
4. **A7** : un confiage entièrement consommé reste listé aujourd'hui ; la bascule en historique après 30 jours sans activité n'est pas implémentée, elle attend de voir si les écrans deviennent réellement illisibles.

