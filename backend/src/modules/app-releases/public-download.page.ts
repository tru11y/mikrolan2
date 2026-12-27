/**
 * Site vitrine public de MikroLan, servi à la racine de `mikrolan.net` (voir
 * `backend/deploy/Caddyfile.download`) et sous `/api/download`.
 *
 * Contraintes non négociables de cette page — elles dictent toute sa forme :
 *
 * 1. **CSP `default-src 'none'; style-src 'unsafe-inline'`** (posée par le contrôleur). Conséquences :
 *    aucun `<script>`, aucune `<img>` (`img-src` retombe sur `'none'`), aucune police web, aucun
 *    domaine tiers. Les seules illustrations possibles sont des SVG **en ligne** dans le document :
 *    ce n'est pas une requête réseau, donc la CSP les laisse passer. Le CSS est en ligne dans un
 *    `<style>`, ce que `style-src 'unsafe-inline'` autorise déjà. **Ne pas élargir la CSP.**
 * 2. **Tous les liens sont relatifs** (`download/apk`, `download/conditions`, …) : la page doit
 *    fonctionner à l'identique sous `/api/download` et à la racine d'un domaine dédié.
 * 3. **Le téléchargement passe toujours par `download/apk`**, qui redirige (302) vers une URL signée
 *    de courte durée générée à chaque clic. Jamais de lien vers un fichier de stockage.
 * 4. **Aucun prix n'est affiché.** Décision produit : la page renvoie vers l'équipe (WhatsApp) et
 *    mentionne l'essai de 7 jours et la gratuité de la gestion locale, sans aucun montant.
 * 5. **Silence public sur le paiement en ligne.** Une seule formulation autorisée, « Paiement en
 *    ligne — bientôt disponible. », en une ligne de la liste des fonctionnalités avec le badge
 *    BIENTÔT. Aucune section, aucun encart, aucune question de FAQ. N'écrire nulle part le nom
 *    d'un prestataire de paiement, d'un opérateur ou d'un moyen de paiement, ni « Mobile Money »,
 *    « passerelle », « API de paiement », « webhook », « commission », ni le parcours d'achat, le
 *    compte marchand ou les clés marchandes. Aucun logo d'opérateur. Aucun engagement de date.
 *
 * Politique de vocabulaire (voir `site/DESIGN.md` §1.1) : la promesse porte sur l'outil
 * d'administration, jamais sur l'activité commerciale du client. On écrit « hotspot Wi-Fi »,
 * « réseau Wi-Fi », « exploitant de hotspot » ; on n'écrit jamais « wifi zone », « vendre du wifi »,
 * « revendre la connexion » ni aucune promesse de revenu. « Vendre » ne qualifie que les tickets.
 */

export interface PublicRelease {
  versionName: string;
  fileSize: number;
  publishedAt: Date | string;
  /** SHA-256 (hex) de l'APK, tel que stocké en base. `null` tant qu'il n'a pas été renseigné. */
  sha256: string | null;
}

export interface LandingExtras {
  /** Lien wa.me déjà validé, ou null. */
  whatsapp: string | null;
  /** Lien TestFlight / App Store déjà validé, ou null tant qu'iOS n'est pas publié. */
  ios: string | null;
}

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;

const frDate = (d: Date | string): string =>
  new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * TODO(contenu) — valeurs que le fondateur doit fournir avant la mise en ligne. Elles sont
 * volontairement vides : un bloc dont la valeur est vide n'est pas rendu du tout, plutôt que
 * d'afficher un cadre vide. **Ne jamais inventer ces valeurs.**
 */
const TODO = {
  /** TODO(contenu) : SHA-256 du certificat de signature de l'APK (`keytool -list` sur le keystore de release). */
  certSha256: '',
  /** TODO(contenu) : raison sociale, forme juridique, immatriculation et siège — mention légale obligatoire. */
  legalEntity: '',
  /** TODO(contenu) : adresse e-mail publique de contact. */
  contactEmail: '',
  /** TODO(contenu) : URL du compte TikTok. */
  tiktokUrl: '',
  /** TODO(contenu) : URL de la page Facebook. */
  facebookUrl: '',
} as const;

// ───────────────────────────────── Tokens de design ─────────────────────────────────
// Repris à l'identique de la console web (`web/tailwind.config.ts`) : le site doit ressembler au
// produit. Police système uniquement — la CSP interdit toute police distante, et c'est tant mieux
// pour une connexion lente.
const CSS = `*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:#0b0b10;color:#f2f2f7;font:16px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
a{color:#a99cff}a:focus-visible,summary:focus-visible{outline:3px solid #fff;outline-offset:3px}
.wrap{max-width:1100px;margin:0 auto;padding:0 20px}
.prose{max-width:720px}
h1,h2,h3{letter-spacing:-.02em}
h1{font-size:clamp(30px,7vw,54px);line-height:1.08;margin:0 0 18px;font-weight:800}
h2{font-size:clamp(23px,4vw,34px);line-height:1.2;margin:0 0 14px;font-weight:700}
h3{font-size:17px;line-height:1.3;margin:0 0 6px;font-weight:600}
p{margin:0 0 14px}
.lead{color:#c3c7dc;font-size:clamp(16px,2.5vw,20px);margin:0 0 26px}
.over{display:block;font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#7c5cff;margin:0 0 12px}
.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px}
/* En-tête : sticky, bordure permanente (aucun JS pour la faire apparaître au scroll). */
header{position:sticky;top:0;z-index:9;background:rgba(11,11,16,.92);border-bottom:1px solid rgba(255,255,255,.06)}
header .wrap{display:flex;align-items:center;gap:16px;height:64px}
.brand{display:flex;align-items:center;gap:10px;font-weight:800;font-size:19px;color:#f2f2f7;text-decoration:none;margin-right:auto}
nav.main{display:none;gap:22px}
nav.main a{color:#8a8a9a;text-decoration:none;font-size:15px}
nav.main a:hover{color:#f2f2f7}
@media(min-width:900px){nav.main{display:flex}}
/* Boutons */
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:13px 22px;border-radius:16px;
font-weight:700;font-size:16px;text-decoration:none;text-align:center;transition:background .15s ease-out,border-color .15s ease-out}
.btn.p{background:#7c5cff;color:#fff;box-shadow:0 8px 28px rgba(124,92,255,.30)}
.btn.p:hover{background:#5b43c4}
.btn.g{background:#1d1d28;color:#f2f2f7;border:1px solid #2a2a38}
.btn.g:hover{border-color:#7c5cff}
.btn.wa{background:#128c7e;color:#fff}
.btn.sm{min-height:40px;padding:9px 16px;font-size:15px;border-radius:12px}
.btn.full{display:flex;width:100%}
.cta{display:flex;flex-direction:column;gap:12px;margin:0 0 16px}
@media(min-width:620px){.cta{flex-direction:row}}
.meta{color:#8a8a9a;font-size:14px;margin:0}
/* Sections */
section{padding:56px 0;border-top:1px solid rgba(255,255,255,.06)}
section.hero{border-top:0;padding:44px 0 56px;background:radial-gradient(60% 60% at 50% 0%,rgba(124,92,255,.18),transparent)}
section.alt{background:#15151d}
@media(min-width:900px){section{padding:84px 0}section.hero{padding:64px 0 84px}}
/* Grilles et cartes */
.grid{display:grid;gap:16px;grid-template-columns:1fr;margin-top:32px}
@media(min-width:720px){.grid.c2,.grid.c3,.grid.c4{grid-template-columns:1fr 1fr}}
@media(min-width:1000px){.grid.c3{grid-template-columns:repeat(3,1fr)}}
.card{background:#15151d;border:1px solid #2a2a38;border-radius:20px;padding:22px}
section.alt .card{background:#1d1d28}
.card p{color:#b4b8cf;font-size:15px;margin:0}
.card .sub{color:#8a8a9a;font-size:14px;margin:0 0 14px}
.pill{display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:12px;margin-bottom:14px;
background:rgba(124,92,255,.15);color:#7c5cff}
.pill.d{background:rgba(239,68,68,.15);color:#ef4444}
.badge{display:inline-block;background:rgba(245,158,11,.15);color:#f59e0b;font-size:11px;font-weight:700;letter-spacing:.4px;
border-radius:999px;padding:2px 9px;margin-left:6px;vertical-align:1px}
/* Listes à coches */
ul.ck{list-style:none;margin:14px 0 0;padding:14px 0 0;border-top:1px solid #2a2a38}
ul.ck li{display:flex;gap:10px;margin:0 0 11px;color:#d3d6e8;font-size:15px}
ul.ck li:last-child{margin-bottom:0}
ul.ck svg{flex:none;margin-top:4px}
/* Bandeau de preuve */
.proof{display:flex;flex-wrap:wrap;gap:8px 20px;margin:0 0 30px;padding:0;list-style:none;color:#8a8a9a}
.proof li{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px}
/* Étapes numérotées */
ol.steps{margin:28px 0 0;padding:0;list-style:none;counter-reset:s}
ol.steps li{counter-increment:s;display:flex;gap:16px;margin:0 0 20px}
ol.steps li:before{content:counter(s);flex:none;width:32px;height:32px;border-radius:50%;background:#7c5cff;color:#fff;
font-weight:800;font-size:15px;display:flex;align-items:center;justify-content:center}
ol.steps h3{margin:4px 0 4px}
ol.steps p{color:#b4b8cf;font-size:15px;margin:0}
/* Encarts */
.note{background:#15151d;border:1px solid #2a2a38;border-left:3px solid #7c5cff;border-radius:12px;padding:16px 18px;color:#b4b8cf;font-size:15px}
.note.w{border-left-color:#f59e0b}
.note h3{color:#f2f2f7}
.note p:last-child{margin-bottom:0}
/* Empreintes */
.hash{margin-top:14px}
.hash dt{color:#8a8a9a;font-size:13px;margin-bottom:4px}
.hash dd{margin:0 0 14px;padding:10px 12px;background:#0b0b10;border:1px solid #2a2a38;border-radius:10px;
font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;word-break:break-all;color:#d3d6e8}
/* FAQ : <details> natif, donc zéro JS. */
details{border-bottom:1px solid #2a2a38}
summary{cursor:pointer;list-style:none;padding:18px 32px 18px 0;font-weight:600;font-size:16px;position:relative}
summary::-webkit-details-marker{display:none}
summary:after{content:"";position:absolute;right:6px;top:25px;width:8px;height:8px;border-right:2px solid #8a8a9a;
border-bottom:2px solid #8a8a9a;transform:rotate(45deg)}
details[open] summary:after{transform:rotate(-135deg);top:28px}
details p{color:#b4b8cf;font-size:15px;margin:0 0 18px;max-width:72ch}
/* Illustration : SVG en ligne (la CSP interdit toute image distante). Dimensions figées → CLS nul. */
.shot{border:1px solid #2a2a38;border-radius:20px;background:#15151d;padding:10px;max-width:300px;margin:34px auto 0}
.shot svg{display:block;width:100%;height:auto;border-radius:12px}
@media(min-width:900px){.hero .wrap{display:grid;grid-template-columns:1.15fr .85fr;gap:48px;align-items:center}
.shot{margin:0;max-width:320px}}
/* Pied de page */
footer{border-top:1px solid rgba(255,255,255,.06);padding:44px 0 48px;color:#8a8a9a;font-size:14px}
.fgrid{display:grid;gap:28px;grid-template-columns:1fr;margin-bottom:30px}
@media(min-width:720px){.fgrid{grid-template-columns:1.4fr 1fr 1fr 1fr}}
.fgrid h3{color:#f2f2f7;font-size:13px;letter-spacing:.08em;text-transform:uppercase;margin:0 0 12px}
.fgrid ul{list-style:none;margin:0;padding:0}
.fgrid li{margin:0 0 9px}
.fgrid a{color:#8a8a9a;text-decoration:none}
.fgrid a:hover{color:#f2f2f7;text-decoration:underline}
.contact{display:flex;flex-wrap:wrap;gap:8px 18px;list-style:none;margin:0 0 18px;padding:0}
.contact a{color:#8a8a9a;text-decoration:none}
.contact a:hover{color:#f2f2f7;text-decoration:underline}
.fine{font-size:12px;line-height:1.55;color:#6f6f80;margin:10px 0 0;max-width:80ch}
@media(prefers-reduced-motion:reduce){*{transition-duration:0s!important}html{scroll-behavior:auto}}`;

// ───────────────────────────────── SVG en ligne ─────────────────────────────────

const LOGO = (size: number): string =>
  `<svg width="${size}" height="${size}" viewBox="0 0 34 34" role="img" aria-label="MikroLan" fill="none" stroke="#7c5cff" stroke-width="3" stroke-linecap="round">
<path d="M5 14a17 17 0 0 1 24 0"/><path d="M10 19a10 10 0 0 1 14 0"/><circle cx="17" cy="25" r="2" fill="#7c5cff" stroke="none"/></svg>`;

const CHECK = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#22c55e" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8.5l3.5 3.5 7.5-8"/></svg>`;

/** Icônes de pilier et de problème : traits simples, une seule couleur héritée. */
const ICONS: Record<string, string> = {
  ticket: '<path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2 2 2 0 0 0 0 4 2 2 0 0 1-2 2H5a2 2 0 0 1-2-2 2 2 0 0 0 0-4z"/><path d="M9 6v2M9 12v2"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6z"/><path d="M9 12l2 2 4-4"/>',
  pulse: '<path d="M3 12h4l2.5-6 4 12L16 12h5"/>',
  grow: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  blind: '<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><path d="M4 4l16 16"/>',
  user: '<path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  road: '<path d="M12 21s7-6.5 7-11a7 7 0 1 0-14 0c0 4.5 7 11 7 11z"/><path d="M9.5 10h5"/>',
};

const icon = (name: string, danger = false): string => {
  const path = ICONS[name] ?? '';
  return `<span class="pill${danger ? ' d' : ''}"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg></span>`;
};

/**
 * TODO(visuel) — emplacement de la capture d'écran de l'application, aux dimensions définitives
 * (300 × 600). La CSP interdit toute image distante : une vraie capture devra être intégrée en SVG
 * en ligne, ou la CSP devra être discutée séparément. En attendant, un gabarit neutre qui réserve
 * exactement la place finale (aucun décalage de mise en page quand il sera remplacé).
 */
const SHOT_PLACEHOLDER = `<div class="shot" role="img" aria-label="Aperçu de l’application MikroLan">
<svg viewBox="0 0 300 600" width="300" height="600" fill="none" aria-hidden="true">
<rect width="300" height="600" rx="12" fill="#1d1d28"/>
<rect x="18" y="26" width="120" height="12" rx="6" fill="#2a2a38"/>
<rect x="18" y="56" width="264" height="86" rx="12" fill="#15151d" stroke="#2a2a38"/>
<rect x="34" y="78" width="88" height="10" rx="5" fill="#2a2a38"/>
<rect x="34" y="100" width="140" height="18" rx="6" fill="#7c5cff" opacity=".45"/>
<rect x="18" y="160" width="126" height="92" rx="12" fill="#15151d" stroke="#2a2a38"/>
<rect x="156" y="160" width="126" height="92" rx="12" fill="#15151d" stroke="#2a2a38"/>
<rect x="18" y="270" width="264" height="56" rx="12" fill="#15151d" stroke="#2a2a38"/>
<rect x="18" y="338" width="264" height="56" rx="12" fill="#15151d" stroke="#2a2a38"/>
<rect x="18" y="406" width="264" height="56" rx="12" fill="#15151d" stroke="#2a2a38"/>
<rect x="18" y="500" width="264" height="48" rx="14" fill="#7c5cff" opacity=".55"/>
</svg></div>`;

// ───────────────────────────────── Contenu ─────────────────────────────────

interface Pillar {
  icon: string;
  title: string;
  sub: string;
  items: ReadonlyArray<{ text: string; soon?: boolean }>;
}

const PROBLEMS: ReadonlyArray<readonly [string, string, string]> = [
  [
    'blind',
    'Vous ne savez pas ce qui se vend',
    'Combien de tickets sont partis aujourd’hui ? Lesquels ont été utilisés ? Sans réponse chiffrée, vous pilotez au ressenti et vous découvrez les écarts en fin de mois, quand il est trop tard.',
  ],
  [
    'user',
    'Le vendeur vend à côté',
    'Un lot de tickets confié à un agent peut être écoulé deux fois, ou ne jamais être déclaré. Tant que personne ne contrôle le ticket au moment de l’usage, la fuite reste invisible.',
  ],
  [
    'road',
    'Un routeur tombe, vous prenez la route',
    'Le hotspot est à vingt kilomètres, il ne répond plus, et la seule façon de savoir pourquoi est d’y aller. Une panne de dix minutes devient une journée perdue.',
  ],
];

const PILLARS: ReadonlyArray<Pillar> = [
  {
    icon: 'ticket',
    title: 'Vendre',
    sub: 'Tickets, impression, vendeurs',
    items: [
      { text: 'Génération de tickets illimitée : par lots, avec la durée, le quota de données et le profil de votre choix.' },
      { text: 'Impression A4 jusqu’à 50 tickets par page, avec ou sans QR code.' },
      // Communication publique volontairement muette sur le paiement en ligne : une seule ligne,
      // sans prestataire, sans moyen de paiement, sans parcours d'achat et sans date. Ne pas étoffer.
      { text: 'Paiement en ligne — bientôt disponible.', soon: true },
      { text: 'Comptes vendeurs : chaque agent a son accès, son périmètre et son historique.' },
      { text: 'Page de connexion personnalisable : cinq modèles, publiés directement sur le routeur depuis l’application.' },
    ],
  },
  {
    icon: 'shield',
    title: 'Contrôler',
    sub: 'Anti-fraude, rapports, caisse',
    items: [
      { text: 'Vérificateurs de tickets : votre agent contrôle le ticket au moment de l’usage. Un ticket déjà consommé est refusé.' },
      { text: 'Rapport de ventes par routeur, par vendeur et par jour — chiffré, pas estimé.' },
      { text: 'Caisse et revenu du jour, en temps réel.' },
      { text: 'Journal d’événements horodaté : qui a généré, qui a imprimé, qui a modifié quoi.' },
      { text: 'Confidentialité des revenus : masquez les montants d’un geste quand quelqu’un regarde votre écran.' },
    ],
  },
  {
    icon: 'pulse',
    title: 'Superviser',
    sub: 'Diagnostic, santé du routeur, accès distant',
    items: [
      { text: 'Sessions actives, charge CPU, mémoire et temps de fonctionnement — sans ouvrir WinBox.' },
      { text: 'Diagnostic automatique : l’application repère les erreurs de configuration du routeur et propose la correction.' },
      { text: 'Accès à distance qui traverse le NAT d’opérateur. Pas d’IP publique à acheter, pas de redirection de port à négocier.' },
      { text: 'Alerte quand un routeur décroche — vous le savez avant vos clients.' },
      { text: 'Sauvegardes et fichiers de configuration accessibles depuis l’application.' },
    ],
  },
  {
    icon: 'grow',
    title: 'Grandir',
    sub: 'Multi-routeurs, RADIUS, multi-sites',
    items: [
      { text: 'Plusieurs routeurs et plusieurs sites dans un seul compte, avec une vue consolidée.' },
      { text: 'Serveur RADIUS centralisé : l’authentification de vos clients ne dépend plus d’un routeur isolé.' },
      { text: 'Liaison de routeurs : un même ticket valable sur plusieurs bornes, avec un quota partagé.' },
      { text: 'Console web et application Android : le même compte, les mêmes données, l’outil qui vous arrange.' },
      { text: 'Double authentification, verrouillage de compte, export et purge de vos données, support avec engagement de délai.' },
    ],
  },
];

const TECH: ReadonlyArray<readonly [string, string, string]> = [
  [
    'RADIUS',
    'Authentification centralisée',
    'Un vrai serveur RADIUS : autorisation, comptabilisation des sessions, changement d’autorisation en cours de session (CoA), synchronisation des clients et réconciliation automatique. Vos forfaits et vos quotas vivent sur la plateforme, pas dans la mémoire d’un seul routeur.',
  ],
  [
    'WIREGUARD',
    'Accès distant managé',
    'Un tunnel WireGuard monté et maintenu pour vous, avec un repli en WebSocket sécurisé sur le port 443. Il traverse les NAT d’opérateur (CGNAT) et les réseaux Wi-Fi qui bloquent les ports non standards. Rien à configurer chez votre fournisseur d’accès.',
  ],
  [
    'ROUTEROS 6 & 7',
    'Compatible des deux côtés',
    'Compatible avec les deux générations de RouterOS, des hAP aux CCR. Les opérations sur le routeur sont idempotentes : relancer une action ne casse jamais une configuration déjà en place.',
  ],
];

const FACTS: ReadonlyArray<readonly [string, string]> = [
  ['Chiffrement AES-256-GCM', 'Les identifiants de vos routeurs sont chiffrés au repos.'],
  ['Sauvegardes chiffrées', 'Base de données sauvegardée chaque nuit, chiffrée, avec restauration à un instant donné.'],
  ['Journal et rétention', 'Journal d’événements, durée de conservation paramétrable, export et purge de vos données.'],
];

const STEPS: ReadonlyArray<readonly [string, string]> = [
  [
    'Téléchargez le fichier',
    'Touchez « Télécharger pour Android ». Si votre navigateur affiche « Fichier potentiellement dangereux », touchez <strong>Télécharger quand même</strong>.',
  ],
  [
    'Ouvrez le fichier .apk',
    'Depuis la notification de téléchargement, ou depuis le dossier Téléchargements de votre téléphone.',
  ],
  [
    'Autorisez cette source',
    'Android vous demande d’autoriser l’installation depuis votre navigateur. Acceptez : la question n’est posée qu’une seule fois.',
  ],
  [
    'Passez l’analyse de Play Protect',
    'Si Google Play Protect affiche « Analyse d’appli recommandée », touchez <strong>Analyser l’appli</strong> — surtout pas « Ne pas installer ». Quand il indique « Cette appli semble sûre », touchez <strong>Installer</strong>.',
  ],
];

const FAQ: ReadonlyArray<readonly [string, string]> = [
  [
    'Faut-il une IP publique ou un abonnement professionnel ?',
    'Non. MikroLan monte un tunnel WireGuard managé entre votre routeur et la plateforme, avec un repli sur le port 443. Il fonctionne derrière le NAT d’opérateur (CGNAT), là où une redirection de port classique est impossible. Vous n’avez rien à demander à votre fournisseur d’accès.',
  ],
  [
    'Quels routeurs MikroTik sont compatibles ?',
    'Les équipements sous RouterOS 6 et RouterOS 7, des hAP aux CCR. Si votre routeur accepte l’API RouterOS, MikroLan sait le piloter.',
  ],
  [
    'Dois-je installer quelque chose sur le routeur ?',
    'Aucun paquet tiers. MikroLan configure votre routeur avec les fonctions natives de RouterOS (hotspot, RADIUS, WireGuard). Toutes les opérations sont idempotentes : on vérifie avant de créer, on ne casse pas une configuration existante.',
  ],
  [
    'Mes tickets déjà générés restent-ils valables ?',
    'Oui. Les tickets déjà présents sur le routeur continuent de fonctionner. MikroLan s’ajoute à votre installation, il ne la remplace pas.',
  ],
  [
    'Que se passe-t-il si ma connexion Internet tombe ?',
    'Votre hotspot continue de fonctionner : l’authentification locale du routeur reste en place et vos clients connectés ne sont pas coupés. Vous perdez seulement la supervision à distance, le temps que la liaison revienne.',
  ],
  [
    'Comment empêchez-vous un vendeur d’écouler un ticket à côté ?',
    'Par les vérificateurs de tickets. Votre agent contrôle le ticket au moment où le client s’en sert ; un ticket déjà consommé est refusé. Chaque lot est rattaché à un vendeur, et le rapport de ventes vous donne le détail par agent.',
  ],
  [
    'Pourquoi l’application n’est-elle pas sur le Play Store ?',
    'Parce qu’elle a besoin d’accéder directement à votre routeur sur le réseau local, ce qui demande des autorisations réseau que la distribution Play encadre strictement. Nous distribuons donc un APK signé, dont nous publions l’empreinte pour que vous puissiez le vérifier.',
  ],
  [
    'Puis-je gérer plusieurs sites avec un seul compte ?',
    'Oui. Plusieurs routeurs et plusieurs sites cohabitent dans un même compte, avec une vue consolidée des ventes et de l’état du parc. La liaison de routeurs permet en plus qu’un même ticket soit valable sur plusieurs bornes, avec un quota partagé.',
  ],
  [
    'Mes identifiants de routeur sont-ils protégés ?',
    'Ils sont chiffrés au repos en AES-256-GCM. L’accès à distance ne s’active qu’après votre autorisation explicite, et vous pouvez la retirer à tout moment.',
  ],
  [
    'Puis-je arrêter et récupérer mes données ?',
    'Oui, à tout moment et sans préavis. Vous pouvez exporter vos données ou demander leur suppression définitive depuis votre compte.',
  ],
];

// ───────────────────────────────── Fragments ─────────────────────────────────

const checklist = (items: Pillar['items']): string =>
  `<ul class="ck">${items
    .map(
      (i) =>
        `<li>${CHECK}<span>${esc(i.text)}${i.soon ? '<span class="badge">BIENTÔT</span>' : ''}</span></li>`,
    )
    .join('')}</ul>`;

const heroSection = (r: PublicRelease): string => `<section class="hero">
<div class="wrap"><div>
<span class="over">Plateforme de gestion de hotspots MikroTik</span>
<h1>Pilotez vos hotspots MikroTik comme un opérateur.</h1>
<p class="lead">Gérez vos tickets, surveillez vos routeurs et coupez la fraude — depuis votre téléphone, où que vous soyez. Même derrière un NAT d’opérateur.</p>
<div class="cta"><a class="btn p" href="download/apk">Télécharger pour Android</a><a class="btn g" href="#equipe">Parler à l’équipe</a></div>
<p class="meta">Version ${esc(r.versionName)} · ${mb(r.fileSize)} · Android 8.0 ou plus</p>
<ul class="proof"><li>RADIUS centralisé</li><li>Tunnel WireGuard managé</li><li>RouterOS 6 et 7</li><li>7 jours d’essai</li></ul>
</div>${SHOT_PLACEHOLDER}</div></section>`;

const problemSection = (): string => `<section aria-labelledby="pb"><div class="wrap">
<div class="prose"><h2 id="pb">Gérer un hotspot à l’aveugle, ça coûte cher.</h2>
<p class="lead">Les tickets partent, l’argent ne rentre pas toujours, et quand un routeur tombe vous l’apprenez par un client mécontent. Ce n’est pas un problème de matériel, c’est un problème d’outil.</p></div>
<div class="grid c3">${PROBLEMS.map(
  ([ic, t, d]) => `<div class="card">${icon(ic, true)}<h3>${esc(t)}</h3><p>${esc(d)}</p></div>`,
).join('')}</div>
<div class="grid"><div class="note"><p>Avec MikroLan : chaque ticket est tracé, chaque vendeur est responsable de son lot, et chaque routeur reste joignable à distance.</p></div></div>
</div></section>`;

const pillarsSection = (): string => `<section id="fonctions" aria-labelledby="fn"><div class="wrap">
<div class="prose"><span class="over">La plateforme</span><h2 id="fn">Quatre choses à faire. Un seul outil.</h2>
<p class="lead">Gérer, contrôler, superviser, grandir. L’application Android et la console web travaillent sur le même compte et les mêmes données.</p></div>
<div class="grid c2">${PILLARS.map(
  (p) =>
    `<div class="card">${icon(p.icon)}<h3>${esc(p.title)}</h3><p class="sub">${esc(p.sub)}</p>${checklist(p.items)}</div>`,
).join('')}</div></div></section>`;

const techSection = (): string => `<section id="technique" class="alt" aria-labelledby="tq"><div class="wrap">
<div class="prose"><span class="over">Sous le capot</span><h2 id="tq">Ce n’est pas une surcouche. C’est l’infrastructure.</h2>
<p class="lead">Beaucoup d’outils se contentent de piloter à distance les écrans de votre routeur. MikroLan fait tourner les briques réseau elles-mêmes : c’est ce qui permet de grandir au-delà d’un seul boîtier.</p></div>
<div class="grid c3">${TECH.map(
  ([tag, t, d]) => `<div class="card"><span class="over mono">${esc(tag)}</span><h3>${esc(t)}</h3><p>${esc(d)}</p></div>`,
).join('')}</div>
<div class="grid c3">${FACTS.map(
  ([t, d]) => `<div class="card"><h3>${esc(t)}</h3><p>${esc(d)}</p></div>`,
).join('')}</div></div></section>`;

/**
 * Remplace l'ancienne section « Tarifs » : aucun montant, aucun palier, aucune mention de devis.
 * On met en avant l'essai et la gratuité de la gestion locale, et on ouvre un échange avec l'équipe.
 */
const teamSection = (whatsapp: string | null): string => `<section id="equipe" aria-labelledby="eq"><div class="wrap prose">
<h2 id="eq">Parlons de votre installation.</h2>
<p class="lead">La gestion locale de votre routeur est gratuite, sans limite de durée. L’inscription ouvre 7 jours d’essai complet, accès à distance compris, sans carte bancaire.</p>
<p>Chaque parc est différent : un routeur dans une cour, ou vingt bornes sur plusieurs sites. Dites-nous ce que vous exploitez, et nous vous dirons comment MikroLan s’y branche — et ce que ça vous coûtera.</p>
${whatsapp ? `<div class="cta"><a class="btn wa" href="${esc(whatsapp)}" rel="noopener">Écrire sur WhatsApp</a><a class="btn g" href="download/apk">Télécharger pour Android</a></div>` : `<div class="cta"><a class="btn p" href="download/apk">Télécharger pour Android</a></div>`}
</div></section>`;

/**
 * Empreintes de vérification. Règle : un champ vide n'est pas rendu, et si les deux sont vides le
 * bloc entier disparaît — mieux vaut rien du tout qu'un cadre vide (c'est précisément le défaut
 * qu'on reproche ailleurs sur ce marché).
 */
const hashes = (apkSha: string | null): string => {
  const rows: string[] = [];
  if (apkSha) rows.push(`<dt>SHA-256 du fichier</dt><dd>${esc(apkSha)}</dd>`);
  if (TODO.certSha256) rows.push(`<dt>SHA-256 du certificat de signature</dt><dd>${esc(TODO.certSha256)}</dd>`);
  if (rows.length === 0) return '';
  return `<ul class="ck"><li>${CHECK}<span><strong>Empreintes de vérification</strong></span></li></ul>
<dl class="hash">${rows.join('')}</dl>
<p class="meta">Comparez ces empreintes avant d’installer. Si elles ne correspondent pas, le fichier ne vient pas de nous : ne l’installez pas.</p>`;
};

const downloadSection = (r: PublicRelease, ios: string | null): string => `<section id="telecharger" class="alt" aria-labelledby="dl"><div class="wrap prose">
<h2 id="dl">Télécharger MikroLan pour Android</h2>
<p class="lead">Le fichier d’installation officiel, avec ses informations de vérification.</p>
<div class="card">
<div class="brand">${LOGO(28)}<span>MikroLan</span></div>
<p class="meta" style="margin:12px 0 18px">Version ${esc(r.versionName)} · ${mb(r.fileSize)} · publiée le ${esc(frDate(r.publishedAt))} · Android 8.0 ou plus</p>
<a class="btn p full" href="download/apk">Télécharger l’APK</a>
${hashes(r.sha256)}
</div>
${iosBlock(ios)}
</div></section>`;

const installSection = (): string => `<section id="installation" aria-labelledby="in"><div class="wrap prose">
<h2 id="in">Installer en 4 étapes</h2>
<p class="lead">MikroLan n’est pas encore sur le Play Store. L’installation prend deux minutes.</p>
<ol class="steps">${STEPS.map(([t, d]) => `<li><div><h3>${esc(t)}</h3><p>${d}</p></div></li>`).join('')}</ol>
<div class="note w"><h3>Pourquoi Android vous prévient</h3>
<p>L’avertissement ne dit pas que l’application est dangereuse. Android affiche exactement le même message pour toute application installée en dehors du Play Store, quelle qu’elle soit. Notre fichier est signé avec notre propre certificat, et nous en publions l’empreinte plus haut : vous pouvez vérifier vous-même qu’il vient bien de nous.</p>
<p>Sur une connexion lente, le téléchargement peut prendre plusieurs minutes. N’éteignez pas l’écran avant la fin.</p></div>
</div></section>`;

const faqSection = (): string => `<section id="faq" class="alt" aria-labelledby="fq"><div class="wrap prose">
<h2 id="fq">Questions fréquentes</h2>
${FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}
</div></section>`;

const finalCta = (whatsapp: string | null): string => `<section aria-labelledby="fc"><div class="wrap prose">
<h2 id="fc">Essayez MikroLan sur votre routeur, aujourd’hui.</h2>
<p class="lead">7 jours d’essai complet, accès à distance compris. Pas de carte bancaire. Installation en deux minutes : téléchargez l’application, créez votre compte, ajoutez votre routeur.</p>
<div class="cta"><a class="btn p" href="download/apk">Télécharger pour Android</a>${whatsapp ? `<a class="btn wa" href="${esc(whatsapp)}" rel="noopener">Écrire sur WhatsApp</a>` : ''}</div>
</div></section>`;

const footerBlock = (whatsapp: string | null): string => {
  const contact: string[] = [];
  if (whatsapp) contact.push(`<li><a href="${esc(whatsapp)}" rel="noopener">WhatsApp</a></li>`);
  // TODO(contenu) : e-mail public et réseaux sociaux — non rendus tant qu'ils ne sont pas fournis.
  if (TODO.contactEmail) contact.push(`<li><a href="mailto:${esc(TODO.contactEmail)}">${esc(TODO.contactEmail)}</a></li>`);
  if (TODO.tiktokUrl) contact.push(`<li><a href="${esc(TODO.tiktokUrl)}" rel="noopener">TikTok</a></li>`);
  if (TODO.facebookUrl) contact.push(`<li><a href="${esc(TODO.facebookUrl)}" rel="noopener">Facebook</a></li>`);

  return `<footer><div class="wrap">
<div class="fgrid">
<div><div class="brand">${LOGO(28)}<span>MikroLan</span></div>
<p class="fine" style="margin-top:12px">La plateforme de gestion de hotspots MikroTik.</p></div>
<div><h3>Produit</h3><ul><li><a href="#fonctions">Fonctions</a></li><li><a href="#technique">Technique</a></li><li><a href="#telecharger">Télécharger</a></li><li><a href="#equipe">Parler à l’équipe</a></li></ul></div>
<div><h3>Ressources</h3><ul><li><a href="#installation">Installation</a></li><li><a href="#faq">Questions fréquentes</a></li><li><a href="#telecharger">Vérifier l’empreinte</a></li></ul></div>
<div><h3>Légal</h3><ul><li><a href="download/conditions">Conditions d’utilisation</a></li><li><a href="download/confidentialite">Politique de confidentialité</a></li><li><a href="download/acces-distant">Autorisation d’accès distant</a></li></ul></div>
</div>
${contact.length > 0 ? `<ul class="contact">${contact.join('')}</ul>` : ''}
<div>© MikroLan${TODO.legalEntity ? ` — ${esc(TODO.legalEntity)}` : ''}</div>
<p class="fine">MikroTik et RouterOS sont des marques déposées de Mikrotikls SIA. MikroLan n’est pas affilié à Mikrotikls SIA.</p>
<p class="fine">MikroLan est un logiciel d’administration de routeurs MikroTik. Il ne fournit aucun accès à Internet et ne revend aucune connectivité. L’exploitation d’un réseau ouvert au public relève de la seule responsabilité de son exploitant, qui doit détenir les autorisations requises.</p>
</div></footer>`;
};

// ───────────────────────────────── Pages ─────────────────────────────────
// Bouton iPhone : lien TestFlight si publié, sinon simple note « bientôt ». Jamais de fichier à
// télécharger côté iOS — Apple interdit l'installation d'un paquet hors App Store / TestFlight.
const iosBlock = (ios: string | null): string =>
  ios
    ? `<a class="btn g full" href="${esc(ios)}" rel="noopener">Télécharger pour iPhone</a>
<p class="meta">Ouvre TestFlight. Installez d’abord l’application TestFlight depuis l’App Store.</p>`
    : `<p class="meta ios-soon">La version iPhone arrive bientôt.</p>`;

export const unavailablePage = (): string =>
  shell(
    'MikroLan',
    `<section class="hero"><div class="wrap"><div class="prose"><h1>MikroLan</h1>
<p class="lead">Le téléchargement est momentanément indisponible. Réessayez dans quelques minutes.</p></div></div></section>`,
    null,
  );

export const landingPage = (r: PublicRelease, extras: LandingExtras = { whatsapp: null, ios: null }): string =>
  shell(
    'MikroLan — Gérez vos hotspots MikroTik depuis votre téléphone',
    heroSection(r) +
      problemSection() +
      pillarsSection() +
      techSection() +
      teamSection(extras.whatsapp) +
      downloadSection(r, extras.ios) +
      installSection() +
      faqSection() +
      finalCta(extras.whatsapp),
    extras.whatsapp,
  );

function shell(title: string, body: string, whatsapp: string | null): string {
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="MikroLan : gérez vos tickets Wi-Fi, surveillez vos routeurs MikroTik et coupez la fraude. RADIUS centralisé, accès à distance derrière CGNAT, application Android et console web. Essai 7 jours.">
<meta name="theme-color" content="#0b0b10"><title>${esc(title)}</title><style>${CSS}</style></head>
<body>
<header><div class="wrap"><a class="brand" href="#top">${LOGO(30)}<span>MikroLan</span></a>
<nav class="main" aria-label="Sections du site"><a href="#fonctions">Fonctions</a><a href="#technique">Technique</a><a href="#faq">FAQ</a><a href="#equipe">Parler à l’équipe</a></nav>
<a class="btn p sm" href="download/apk">Télécharger</a></div></header>
<main id="top">${body}</main>
${footerBlock(whatsapp)}
</body></html>`;
}
