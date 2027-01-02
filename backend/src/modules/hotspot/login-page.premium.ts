/**
 * Les trois modèles « premium » : onglets ticket / compte, forfaits en vente
 * et paiement en ligne. Mêmes contraintes que les modèles simples : ASCII,
 * aucune image, chaque fichier sous la limite relisible par le routeur.
 */

export const PREMIUM_TEMPLATES = ['orbite', 'affiche', 'pass'] as const;
export type PremiumTemplateId = (typeof PREMIUM_TEMPLATES)[number];

export function isPremium(template: string): template is PremiumTemplateId {
  return (PREMIUM_TEMPLATES as readonly string[]).includes(template);
}

interface PremiumSkin {
  label: string;
  themeColor: string;
  headline: string;
  css: string;
}

export const PREMIUM_SKINS: Record<PremiumTemplateId, PremiumSkin> = {
  orbite: {
    label: 'Orbite',
    themeColor: '#05060d',
    headline: 'R&#233;seau en ligne',
    css: `:root{--bg:#05060d;--card:#ffffff12;--text:#fff;--muted:#9ca3c0;--field:#0007;--line:#ffffff24;--a:linear-gradient(100deg,#67e8f9,#818cf8);--oa:#050816;--p:#34d399;--op:#032;--f:#7df9ff}
body{background:radial-gradient(circle at 10% 10%,#0ea5e955,transparent 40%),radial-gradient(circle at 100% 30%,#7c3aed66,transparent 45%),radial-gradient(circle at 40% 100%,#10b98140,transparent 45%),var(--bg)}
svg{width:132px;height:132px;color:#7dd3fc;filter:drop-shadow(0 0 14px #38bdf8)}
h1{letter-spacing:.14em;font-size:28px}.card{border:1px solid var(--line)}.plans a.hi{border-color:#34d399;box-shadow:0 0 22px #34d39955}`,
  },
  affiche: {
    label: 'Affiche',
    themeColor: '#9a3412',
    headline: 'Restez connect&#233;.',
    css: `:root{--bg:#fff;--card:#fff;--text:#16130f;--muted:#78716c;--field:#fff;--line:#e7e5e4;--a:#f25c05;--oa:#fff;--p:#16130f;--op:#fff;--f:#f25c05}
main{padding-top:0}header{margin:0 -16px -24px;padding:36px 24px 52px;text-align:left;color:#fff;background:radial-gradient(circle at 80% 20%,#fde04799,transparent 30%),radial-gradient(circle at 20% 80%,#ec489999,transparent 35%),linear-gradient(160deg,#431407,#9a3412 55%,#f25c05)}
svg{width:56px;height:56px}h1{font-size:18px;text-align:left}.sub{color:#fff;font-size:44px;line-height:1;font-weight:800;letter-spacing:-.03em}
.card{position:relative;border-radius:28px;box-shadow:0 8px 30px #0002}.tabs .on{background:#16130f;color:#fff}.plans{grid-template-columns:1fr}.plans a{display:flex;justify-content:space-between;align-items:center}.plans b{display:inline;font-size:18px}.plans a.hi{border-color:#f25c05;background:#fff6ef}`,
  },
  pass: {
    label: 'Pass',
    themeColor: '#f4efe4',
    headline: "Un ticket, et c'est parti.",
    css: `:root{--bg:#f4efe4;--card:#16130f;--text:#16130f;--muted:#776f60;--field:#241f19;--line:#16130f;--a:#c6f432;--oa:#16130f;--p:#16130f;--op:#fff;--f:#c6f432}
header{text-align:left}svg{width:56px;height:56px}h1{text-align:left;font-size:18px}.sub{color:var(--text);font-size:36px;line-height:1.05;font-weight:900;letter-spacing:-.04em}
.card{color:#fff;border-radius:22px}.tabs button{color:#a8a29e}.tabs .on{color:#fff}
.plans{grid-template-columns:repeat(3,1fr)}.plans a{background:#fff;border-width:2px}.plans a.hi{background:#ff6b3d;box-shadow:4px 4px 0 #16130f}`,
  },
};

export const PREMIUM_BASE_CSS = `*{box-sizing:border-box}html,body{margin:0;min-height:100%}
body{background:var(--bg);color:var(--text);font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:400px;margin:0 auto;padding:24px 16px}header{text-align:center;margin-bottom:16px}
h1{margin:4px 0;line-height:1.2;overflow-wrap:anywhere}h2{font-size:18px;margin:20px 0 10px}.sub{margin:0;color:var(--muted)}
.card{background:var(--card);border-radius:24px;padding:16px}
.tabs{display:flex;background:#8883;border-radius:14px;padding:4px;margin-bottom:12px}
.tabs button{flex:1;padding:9px;border:0;border-radius:11px;background:none;color:var(--muted);font:700 14px system-ui,sans-serif}.tabs .on{background:#8886;color:var(--text)}
label{display:block;margin-bottom:6px;font-size:13px;font-weight:600}
input{display:block;width:100%;height:52px;margin-bottom:12px;padding:0 14px;border:1px solid var(--line);border-radius:14px;background:var(--field);color:inherit;font:700 20px system-ui,sans-serif}
input:focus,a:focus,button:focus{outline:3px solid var(--f);outline-offset:2px}
.btn{display:block;width:100%;min-height:52px;padding:15px;border:0;border-radius:16px;background:var(--a);color:var(--oa);font:800 16px system-ui,sans-serif;text-align:center;text-decoration:none;cursor:pointer}
.pay{background:var(--p);color:var(--op);margin-top:12px}
.plans{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.plans a{display:block;padding:12px;border:1px solid var(--line);border-radius:16px;color:var(--text);text-decoration:none;font-size:13px}.plans b{display:block;font-size:22px}
.ops{display:flex;gap:6px;justify-content:center;margin-top:10px}.ops i{font:800 11px system-ui,sans-serif;padding:3px 10px;border-radius:20px;color:#fff}
.err{margin-bottom:12px;padding:10px 12px;border-radius:10px;background:#fee2e2;color:#991b1b;font-size:14px}
[hidden]{display:none}
.help{margin-top:16px;text-align:center;font-size:13px;color:var(--muted)}`;

export const PREMIUM_TABS_JS = `var f=document.forms.login,t0=document.getElementById('t0'),t1=document.getElementById('t1'),pw=document.getElementById('pw'),lu=document.getElementById('lu'),withPw=false;
function tab(v){withPw=v;pw.hidden=!v;lu.textContent=v?"Nom d'utilisateur":'Code du ticket';t0.className=v?'':'on';t1.className=v?'on':''}
if(t0){t0.onclick=function(){tab(false)};t1.onclick=function(){tab(true)}}`;

/** Couleur choisie par l'opérateur, avec un texte lisible dessus. */
export function accentCss(color: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const ink = r * 299 + g * 587 + b * 114 > 150_000 ? '#111' : '#fff';
  return `:root{--a:${color};--oa:${ink};--f:${color}}`;
}

const GLOBE = `<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="50" cy="50" r="46"/>${[
  [0, 16],
  [36, 30],
  [72, 12],
  [108, 40],
  [144, 22],
]
  .map(([a, r]) => `<ellipse cx="50" cy="50" rx="46" ry="${r}" transform="rotate(${a} 50 50)"/>`)
  .join('')}</svg>`;

const OPERATORS =
  '<div class="ops"><i style="background:#c2410c">Orange</i><i style="background:#fc0;color:#111">MTN</i><i style="background:#0066b3">Moov</i><i style="background:#0369a1">Wave</i></div>';

export interface PremiumOffer {
  /** Lien d'achat, déjà échappé. */
  href: string;
  /** Nom et prix, déjà échappés. */
  name: string;
  price: string;
}

export function premiumBody(o: {
  template: PremiumTemplateId;
  name: string;
  payUrl: string | null;
  offers: PremiumOffer[];
  /** Textes de l'opérateur, déjà échappés ; vides = valeur du modèle, pas d'aide. */
  message: string;
  phone: string;
  showAccount: boolean;
}): string {
  // Le forfait mis en avant : le troisième quand il existe.
  const highlighted = Math.min(2, o.offers.length - 1);
  const plans = o.offers
    .map(
      (p, i) =>
        `<a${i === highlighted ? ' class="hi"' : ''} href="${p.href}">${p.name}<b>${p.price} F</b></a>`,
    )
    .join('\n');
  const shop = o.payUrl
    ? `${plans ? `<h2>Pas de ticket ?</h2>\n<div class="plans">\n${plans}\n</div>\n` : ''}<a class="btn pay" href="${o.payUrl}">Payer en ligne</a>\n${OPERATORS}`
    : '';

  return `<header>
${GLOBE}
<h1>${o.name}</h1>
<p class="sub">${o.message || PREMIUM_SKINS[o.template].headline}</p>
</header>
<div class="card">
$(if error)<div class="err" role="alert">$(error)</div>$(endif)
<form name="login" action="$(link-login-only)" method="post">
<input type="hidden" name="dst" value="$(link-orig)">
<input type="hidden" name="popup" value="true">
${o.showAccount ? '<div class="tabs"><button class="on" id="t0" type="button">Code ticket</button><button id="t1" type="button">Mon compte</button></div>\n' : ''}<label id="lu" for="u">Code du ticket</label>
<input id="u" name="username" type="text" value="$(username)" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" required>
<div id="pw" hidden><label for="p">Mot de passe</label><input id="p" name="password" type="password" autocomplete="off"></div>
<button class="btn" type="submit">Se connecter</button>
</form>
</div>
${shop}
$(if trial == 'yes')<a class="btn pay" href="$(link-login-only)?dst=$(link-orig-esc)&amp;username=T-$(mac-esc)">Essai gratuit</a>$(endif)${o.phone ? `\n<p class="help">Besoin d'aide ? ${o.phone}</p>` : ''}`;
}
