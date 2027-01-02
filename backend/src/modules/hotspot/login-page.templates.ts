import { createHash } from 'node:crypto';
import {
  PREMIUM_BASE_CSS,
  PREMIUM_SKINS,
  PREMIUM_TABS_JS,
  PREMIUM_TEMPLATES,
  accentCss,
  isPremium,
  premiumBody,
  type PremiumOffer,
} from './login-page.premium';

/**
 * Pages de connexion du hotspot, servies par le routeur lui-même à un client
 * qui n'a pas encore internet : rien ne vient d'ailleurs que du routeur.
 *
 * La page tient en trois petits fichiers ASCII (HTML, style, script). Chacun
 * reste sous la taille qu'un routeur sait relire par son API : après l'envoi,
 * le serveur compare le contenu reçu octet pour octet (voir hotspot.ops.ts).
 *
 * Les `$(...)` sont des variables RouterOS, remplacées par le routeur à chaque
 * affichage. Les modèles simples partagent la même structure ; les
 * premium (login-page.premium.ts) ajoutent onglets et forfaits. La connexion
 * se comporte partout pareil, pour qu'un opérateur puisse en
 * changer sans que ses clients aient à réapprendre la page.
 */

const SIMPLE_TEMPLATES = ['classique', 'nuit', 'soleil', 'lagune', 'wax'] as const;
type SimpleTemplateId = (typeof SIMPLE_TEMPLATES)[number];
export const LOGIN_PAGE_TEMPLATES = [...PREMIUM_TEMPLATES, ...SIMPLE_TEMPLATES] as const;
export type LoginPageTemplateId = (typeof LOGIN_PAGE_TEMPLATES)[number];

export interface LoginPageOffer {
  id: string;
  name: string;
  priceXof: number;
}

export interface LoginPageOptions {
  template: LoginPageTemplateId;
  /** Nom affiché en tête de page (enseigne de l'opérateur). */
  hotspotName: string;
  /** Lien du portail de vente ; `null` = pas de bouton « Payer ici ». */
  payUrl: string | null;
  /** Forfaits en vente, affichés par les modèles premium. */
  offers?: LoginPageOffer[];
  /** Réglages des modèles premium ; absents = automatique. */
  message?: string;
  phone?: string;
  color?: string;
  showPlans?: boolean;
  showAccount?: boolean;
}

interface Skin {
  label: string;
  /** Couleur de la barre du navigateur. */
  themeColor: string;
  vars: Record<string, string>;
  /** Règles propres au modèle, ajoutées après le socle commun. */
  extraCss?: string;
}

const SKINS: Record<SimpleTemplateId, Skin> = {
  classique: {
    label: 'Classique',
    themeColor: '#f3f5f9',
    vars: {
      bg: '#f3f5f9',
      card: '#fff',
      text: '#111827',
      muted: '#6b7280',
      field: '#f9fafb',
      line: '#d1d5db',
      accent: '#1d4ed8',
      'on-accent': '#fff',
      pay: '#047857',
      'on-pay': '#fff',
    },
    extraCss: '.card{box-shadow:0 8px 30px rgba(17,24,39,.08)}',
  },
  nuit: {
    label: 'Nuit',
    themeColor: '#0b1220',
    vars: {
      bg: 'radial-gradient(120% 80% at 50% 0,#16233f 0,#0b1220 60%)',
      card: '#111a2e',
      text: '#f1f5f9',
      muted: '#94a3b8',
      field: '#0b1220',
      line: '#26324d',
      accent: '#38bdf8',
      'on-accent': '#04121f',
      pay: '#34d399',
      'on-pay': '#03241a',
    },
    extraCss: '.card{border:1px solid #26324d}',
  },
  soleil: {
    label: 'Soleil',
    themeColor: '#f59e0b',
    vars: {
      bg: 'linear-gradient(160deg,#fbbf24 0,#f97316 55%,#c2410c 100%)',
      card: '#fffaf0',
      text: '#3b1d06',
      muted: '#8a5a2b',
      field: '#fff',
      line: '#f3d9b1',
      accent: '#c2410c',
      'on-accent': '#fff',
      pay: '#14532d',
      'on-pay': '#fff',
    },
    extraCss: 'h1{color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.25)}.card{border-radius:24px}.btn{border-radius:999px}',
  },
  lagune: {
    label: 'Lagune',
    themeColor: '#0e7490',
    vars: {
      bg: 'linear-gradient(200deg,#0e7490 0,#0f766e 45%,#134e4a 100%)',
      card: 'rgba(255,255,255,.14)',
      text: '#fff',
      muted: '#cdeee9',
      field: 'rgba(255,255,255,.16)',
      line: 'rgba(255,255,255,.35)',
      accent: '#fff',
      'on-accent': '#0f5e57',
      pay: '#fde047',
      'on-pay': '#3f3200',
    },
    extraCss:
      '.card{border:1px solid rgba(255,255,255,.3);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}input::placeholder{color:#cdeee9}',
  },
  wax: {
    label: 'Wax',
    themeColor: '#7c2d12',
    vars: {
      bg: 'repeating-linear-gradient(45deg,#7c2d12 0 18px,#9a3412 18px 36px),#7c2d12',
      card: '#fff7ed',
      text: '#1c1917',
      muted: '#78716c',
      field: '#fff',
      line: '#1c1917',
      accent: '#1c1917',
      'on-accent': '#fde68a',
      pay: '#facc15',
      'on-pay': '#1c1917',
    },
    extraCss:
      'h1{color:#fde68a}.card{border:3px solid #1c1917;border-radius:6px;box-shadow:8px 8px 0 #1c1917}.btn,input{border-radius:4px}input{border-width:2px}',
  },
};

const BASE_CSS = `*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{background:var(--bg);background-attachment:fixed;color:var(--text);font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:400px;margin:0 auto;padding:32px 16px}
h1{margin:0 0 20px;font-size:24px;line-height:1.2;text-align:center;overflow-wrap:anywhere}
.card{background:var(--card);border-radius:16px;padding:20px;margin-bottom:16px}
label{display:block;margin:0 0 6px;font-size:14px;font-weight:600}
input{display:block;width:100%;height:52px;margin:0 0 14px;padding:0 14px;border:1px solid var(--line);border-radius:12px;background:var(--field);color:var(--text);font:inherit;font-size:18px}
input:focus,.btn:focus,.link:focus{outline:3px solid var(--accent);outline-offset:2px}
.btn{display:block;width:100%;min-height:52px;padding:14px;border:0;border-radius:12px;background:var(--accent);color:var(--on-accent);font:inherit;font-weight:700;text-align:center;text-decoration:none;cursor:pointer}
.pay{background:var(--pay);color:var(--on-pay)}
.link{display:block;width:100%;margin-top:12px;padding:8px;border:0;background:none;color:var(--muted);font:inherit;font-size:14px;text-align:center;text-decoration:underline;cursor:pointer}
.err{margin:0 0 14px;padding:10px 12px;border-radius:10px;background:#fee2e2;color:#991b1b;font-size:14px}
p{margin:0 0 12px;color:var(--muted);font-size:14px}
[hidden]{display:none}`;

/**
 * MD5 compact : le hotspot en mode CHAP attend md5(id + mot de passe + défi),
 * et la page ne peut charger aucun script hors de ce fichier.
 */
const MD5_JS = `function md5(s){var K=[],w=[],n=s.length,i,j,o,h=[1732584193,-271733879,-1732584194,271733878],S=[7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21];
for(i=0;i<64;i++)K[i]=Math.floor(Math.abs(Math.sin(i+1))*4294967296)|0;
var len=((n+8>>6)+1)*16;for(i=0;i<len;i++)w[i]=0;
for(i=0;i<n;i++)w[i>>2]|=(s.charCodeAt(i)&255)<<i%4*8;
w[n>>2]|=128<<n%4*8;w[len-2]=n*8;
for(o=0;o<len;o+=16){var a=h[0],b=h[1],c=h[2],d=h[3];
for(i=0;i<64;i++){var r=i>>4,f,g;
if(r==0){f=b&c|~b&d;g=i}else if(r==1){f=d&b|~d&c;g=(5*i+1)%16}else if(r==2){f=b^c^d;g=(3*i+5)%16}else{f=c^(b|~d);g=7*i%16}
var x=a+f+K[i]+w[o+g]|0,q=S[r*4+i%4];a=d;d=c;c=b;b=b+(x<<q|x>>>32-q)|0}
h[0]=h[0]+a|0;h[1]=h[1]+b|0;h[2]=h[2]+c|0;h[3]=h[3]+d|0}
var out='';for(i=0;i<4;i++)for(j=0;j<4;j++){var v=h[i]>>>j*8&255;out+=(v<16?'0':'')+v.toString(16)}
return out}`;

/**
 * Un ticket MikroLan se connecte avec son seul code (identifiant = mot de
 * passe). Le mode « identifiant + mot de passe » reste offert pour les comptes
 * créés à la main sur le routeur avant MikroLan. `CHAP` est posé par la page :
 * les variables RouterOS ne sont remplacées que dans le HTML.
 */
const PAGE_JS = `var f=document.forms.login,m=document.getElementById('mode'),pw=document.getElementById('pw'),lu=document.getElementById('lu'),withPw=false;
m.onclick=function(){withPw=!withPw;pw.hidden=!withPw;lu.textContent=withPw?'Identifiant':'Code du ticket';m.textContent=withPw?"J'ai un code de ticket":"J'ai un identifiant et un mot de passe"};`;

const SUBMIT_JS = `f.onsubmit=function(){var u=f.username.value.replace(/^\\s+|\\s+$/g,''),p=withPw?f.password.value:u;f.username.value=u;
if(CHAP)p=md5(CHAP[0]+p+CHAP[1]);
f.password.value=p;return true};`;

/** Réponse CHAP attendue par le hotspot quand il en propose une, sinon mot de passe en clair. */
const CHAP_FROM_ROUTER = "$(if chap-id)['$(chap-id)','$(chap-challenge)']$(else)null$(endif)";

/** Au-delà, un routeur RouterOS 6 ne rend plus le contenu d'un fichier par son API. */
export const LOGIN_PAGE_FILE_MAX_BYTES = 3800;
const MAX_OFFERS = 6;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const OFFER_NAME_MAX = 16;

export interface LoginPageFile {
  name: string;
  content: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Hors ASCII en entités numériques : le fichier se relit à l'identique quel que soit l'encodage du routeur. */
function asciiHtml(value: string): string {
  return escapeHtml(value).replace(/[^\x20-\x7e]/gu, (ch) => `&#${ch.codePointAt(0)};`);
}

/** Texte libre de l'opérateur : `$` retiré, sinon RouterOS y lirait une variable. */
function operatorText(value: string): string {
  return asciiHtml(value.replace(/\$/g, '').trim());
}

/** Seul un lien HTTPS bien formé devient un bouton : tout le reste est ignoré. */
function safePayUrl(payUrl: string | null): string | null {
  if (!payUrl) return null;
  let url: URL;
  try {
    url = new URL(payUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || payUrl.includes('$')) return null;
  return asciiHtml(url.toString());
}

/** Nom lié au contenu : un navigateur ne ressert jamais l'ancien style d'un autre modèle. */
function hashedName(content: string, extension: 'css' | 'js'): string {
  return `ml-${createHash('sha256').update(content).digest('hex').slice(0, 8)}.${extension}`;
}

export function loginPageLabel(template: LoginPageTemplateId): string {
  return isPremium(template) ? PREMIUM_SKINS[template].label : SKINS[template].label;
}

/** Liens d'achat et libellés échappés ; le forfait choisi est présélectionné sur le portail. */
function premiumOffers(offers: LoginPageOffer[], payUrl: string): PremiumOffer[] {
  return offers.slice(0, MAX_OFFERS).map((offer) => ({
    href: `${payUrl}?plan=${encodeURIComponent(offer.id)}`,
    name: operatorText(offer.name.slice(0, OFFER_NAME_MAX)),
    price: String(offer.priceXof),
  }));
}

/** Habillage simple : un formulaire, un bouton de paiement. */
function simpleBody(name: string, payUrl: string | null): string {
  const payCard = payUrl
    ? `<div class="card"><p>Pas encore de ticket ? Achetez-le par Mobile Money, vous le recevez tout de suite.</p>
<a class="btn pay" href="${payUrl}">Payer ici</a></div>`
    : '';
  return `<h1>${name}</h1>
<div class="card">
$(if error)<div class="err" role="alert">$(error)</div>$(endif)
<form name="login" action="$(link-login-only)" method="post">
<input type="hidden" name="dst" value="$(link-orig)">
<input type="hidden" name="popup" value="true">
<label id="lu" for="u">Code du ticket</label>
<input id="u" name="username" type="text" value="$(username)" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required>
<div id="pw" hidden>
<label for="p">Mot de passe</label>
<input id="p" name="password" type="password" autocomplete="off">
</div>
<button class="btn" type="submit">Se connecter</button>
<button class="link" id="mode" type="button">J'ai un identifiant et un mot de passe</button>
</form>
</div>
${payCard}
$(if trial == 'yes')<div class="card"><a class="btn" href="$(link-login-only)?dst=$(link-orig-esc)&amp;username=T-$(mac-esc)">Essai gratuit</a></div>$(endif)`;
}

function skinAssets(template: LoginPageTemplateId, color?: string): { themeColor: string; css: string; js: string } {
  if (isPremium(template)) {
    const skin = PREMIUM_SKINS[template];
    return {
      themeColor: skin.themeColor,
      css: `${PREMIUM_BASE_CSS}\n${skin.css}\n${color && HEX_COLOR.test(color) ? `${accentCss(color)}\n` : ''}`,
      js: `${MD5_JS}\n${PREMIUM_TABS_JS}\n${SUBMIT_JS}\n`,
    };
  }
  const skin = SKINS[template];
  const vars = Object.entries(skin.vars)
    .map(([name, value]) => `--${name}:${value}`)
    .join(';');
  return {
    themeColor: skin.themeColor,
    css: `:root{${vars}}\n${BASE_CSS}\n${skin.extraCss ?? ''}\n`,
    js: `${MD5_JS}\n${PAGE_JS}\n${SUBMIT_JS}\n`,
  };
}

function build(options: LoginPageOptions, target: 'router' | 'preview'): LoginPageFile[] {
  const { themeColor, css, js } = skinAssets(options.template, options.color);
  const cssName = hashedName(css, 'css');
  const jsName = hashedName(js, 'js');
  const inline = target === 'preview';

  const name = operatorText(options.hotspotName) || 'WiFi';
  const payUrl = safePayUrl(options.payUrl);
  const offers =
    payUrl && options.showPlans !== false ? premiumOffers(options.offers ?? [], payUrl) : [];
  const message = operatorText(options.message ?? '');
  const phone = operatorText(options.phone ?? '');
  const showAccount = options.showAccount !== false;

  const document = (body: string): string => `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="pragma" content="no-cache">
<meta http-equiv="expires" content="-1">
<meta name="theme-color" content="${themeColor}">
<title>${name}</title>
${inline ? `<style>${css}</style>` : `<link rel="stylesheet" href="${cssName}">`}
</head>
<body>
<main>
${body}
</main>
<script>var CHAP=${inline ? 'null' : CHAP_FROM_ROUTER};</script>
${inline ? `<script>${js}</script>` : `<script src="${jsName}"></script>`}
</body>
</html>
`;

  let html: string;
  if (isPremium(options.template)) {
    const template = options.template;
    const render = (shown: PremiumOffer[]) =>
      premiumBody({ template, name, payUrl, offers: shown, message, phone, showAccount });
    // Les derniers forfaits sautent tant que la page dépasse ce qu'un routeur sait relire ;
    // le portail les propose tous.
    let count = offers.length;
    html = document(render(offers));
    while (!inline && count > 0 && Buffer.byteLength(html, 'utf8') >= LOGIN_PAGE_FILE_MAX_BYTES) {
      html = document(render(offers.slice(0, --count)));
    }
  } else {
    html = document(simpleBody(name, payUrl));
  }

  const page = { name: 'login.html', content: html };
  return inline
    ? [page]
    : [{ name: cssName, content: css }, { name: jsName, content: js }, page];
}

/** Les fichiers à poser sur le routeur ; `login.html` vient en dernier, une fois ses dépendances en place. */
export function renderLoginPage(options: LoginPageOptions): LoginPageFile[] {
  return build(options, 'router');
}

/**
 * La page en un seul document, telle qu'un client la verrait sans erreur ni
 * essai gratuit : sert à l'aperçu, hors de tout routeur pour remplacer les variables.
 */
export function renderLoginPagePreview(options: LoginPageOptions): string {
  return build(options, 'preview')[0].content
    .replace(/\$\(if [^)]*\)[\s\S]*?\$\(endif\)/g, '')
    .replace(/\$\([a-z-]+\)/g, '');
}
