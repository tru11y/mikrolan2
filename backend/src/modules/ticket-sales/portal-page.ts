/**
 * Pages d'achat du client final. Aucune ressource externe : elles doivent
 * s'afficher derrière le walled-garden d'un hotspot, sur une connexion lente.
 * Toute donnée variable passe par un bloc JSON puis `textContent` : jamais de
 * HTML construit à partir du nom d'un tenant ou d'un forfait.
 */
import { PAYMENT_LOGOS } from './portal-logos';

const CSS = `*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:#f6f7fb;color:#14202b;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:440px;margin:0 auto;padding:16px}
header{padding:8px 0 16px}h1{margin:0;font-size:20px}h2{margin:24px 0 8px;font-size:16px}
.muted{color:#4a5b6c;font-size:14px}.center{text-align:center}
fieldset{border:0;margin:0;padding:0}legend{padding:0;margin:24px 0 8px;font-weight:700}
.opt{display:block;position:relative;margin-bottom:8px}
.opt input{position:absolute;opacity:0;width:100%;height:100%;margin:0;cursor:pointer}
.opt>span{display:flex;justify-content:space-between;gap:12px;min-height:48px;align-items:center;padding:12px 16px;background:#fff;border:2px solid #dfe3ee;border-radius:12px}
.opt input:checked+span{border-color:#5546d6;background:#efedfd}
.opt input:focus-visible+span,button:focus-visible,a:focus-visible,input[type=tel]:focus-visible{outline:2px solid #5546d6;outline-offset:2px}
.price{font-weight:700;white-space:nowrap}
.pills{display:flex;flex-wrap:wrap;gap:8px}.pills .opt{margin:0;flex:1 0 45%}.pills .opt>span{justify-content:flex-start;gap:10px;font-weight:600}.pills img{width:28px;height:28px;border-radius:6px}
label.field{display:block;margin-top:16px;font-weight:700}
.tel{display:flex;margin-top:8px;background:#fff;border:2px solid #dfe3ee;border-radius:12px;overflow:hidden}
.tel b{padding:12px;background:#eef0f6;font-weight:600}
.tel input{flex:1;min-width:0;border:0;padding:12px;font:inherit;min-height:48px;background:#fff;color:inherit}
.btn{display:block;width:100%;min-height:52px;margin-top:24px;padding:12px;border:0;border-radius:12px;background:#5546d6;color:#fff;font:inherit;font-weight:700;text-align:center;text-decoration:none;cursor:pointer}
.btn[disabled]{background:#a9a4dc;cursor:default}
.btn.ghost{background:#fff;color:#5546d6;border:2px solid #5546d6;margin-top:12px}
.alert{margin-top:16px;padding:12px 16px;border-radius:12px;background:#fdecea;color:#8c1d18;border:1px solid #f3b8b3}
.card{margin-top:16px;padding:24px 16px;background:#fff;border:1px solid #dfe3ee;border-radius:12px;text-align:center}
.icon{font-size:40px;line-height:1}.ok{color:#0a7a4b}.err{color:#b3261e}
.code{margin:8px 0;font:700 32px/1.2 ui-monospace,Menlo,Consolas,monospace;letter-spacing:4px;word-break:break-all}
.spin{width:40px;height:40px;margin:0 auto;border:4px solid #dfe3ee;border-top-color:#5546d6;border-radius:50%;animation:r 1s linear infinite}
@keyframes r{to{transform:rotate(360deg)}}[hidden]{display:none!important}`;

const SHARED_JS = `function $(i){return document.getElementById(i)}
function show(i,v){$(i).hidden=!v}
function xof(n){return String(n).replace(/\\B(?=(\\d{3})+$)/g,' ')+' F'}
function api(m,p,b,k){var h={'Accept':'application/json'};if(b)h['Content-Type']='application/json';if(k)h['Idempotency-Key']=k;
return fetch('../public/'+p,{method:m,headers:h,body:b?JSON.stringify(b):undefined,cache:'no-store'}).then(function(r){return r.json().catch(function(){return{}}).then(function(j){return{ok:r.ok,status:r.status,body:j}})})}`;

// Une coupure réseau ne dit pas si la commande est partie : la clé d'idempotence
// est alors conservée, pour qu'un nouvel appui retrouve la même commande au lieu
// d'en payer une seconde. Elle ne change qu'après une réponse nette du serveur.
const PORTAL_JS = `var D=JSON.parse($('data').textContent),key=uuid(),busy=false;
function uuid(){var b=new Uint8Array(16);crypto.getRandomValues(b);b[6]=b[6]&15|64;b[8]=b[8]&63|128;var s='';for(var i=0;i<16;i++){s+=(b[i]+256).toString(16).slice(1);if(i==3||i==5||i==7||i==9)s+='-'}return s}
function dur(m){if(m%1440==0)return m/1440+(m==1440?' jour':' jours');if(m%60==0)return m/60+(m==60?' heure':' heures');return m+' min'}
function vol(mb){return mb>=1024?(mb/1024).toFixed(mb%1024?1:0).replace('.',',')+' Go':mb+' Mo'}
function opt(name,value,left,right,checked,logo){var l=document.createElement('label');l.className='opt';var i=document.createElement('input');i.type='radio';i.name=name;i.value=value;i.checked=checked;var s=document.createElement('span');if(logo){var g=document.createElement('img');g.src=logo;g.alt='';s.appendChild(g)}var a=document.createElement('span');a.textContent=left;s.appendChild(a);if(right){var p=document.createElement('span');p.className='price';p.textContent=right;s.appendChild(p)}l.appendChild(i);l.appendChild(s);return l}
function val(n){var e=document.querySelector('input[name='+n+']:checked');return e?e.value:null}
function plan(){var id=val('plan');for(var i=0;i<D.plans.length;i++)if(D.plans[i].id==id)return D.plans[i];return null}
function direct(){var m=val('method');return m=='mtn'||m=='moov'}
function digits(){return $('phone').value.replace(/\\D/g,'').replace(/^225/,'')}
function sync(){var p=plan();show('phonebox',direct());$('pay').textContent=busy?'Préparation du paiement…':'Payer '+(p?xof(p.priceXof):'');$('pay').disabled=busy||!p}
function fail(t,keep){$('error').textContent=t;show('error',true);busy=false;if(!keep)key=uuid();sync()}
var NAMES={wave:'Wave',orange:'Orange Money',mtn:'MTN MoMo',moov:'Moov Money',djamo:'Djamo'};
if(!D.plans.length){show('empty',true)}else{
var want=/[?&]plan=([\\w-]+)/.exec(location.search||''),sel=0;D.plans.forEach(function(p,i){if(want&&p.id==want[1])sel=i});
D.plans.forEach(function(p,i){$('plans').appendChild(opt('plan',p.id,p.name+' · '+dur(p.durationMinutes)+(p.dataLimitMb?' · '+vol(p.dataLimitMb):''),xof(p.priceXof),i==sel))});
D.paymentMethods.forEach(function(m,i){$('methods').appendChild(opt('method',m,NAMES[m]||m,null,i==0,D.logos[m]))});
show('form',true);sync();
$('form').addEventListener('change',sync);
$('form').addEventListener('submit',function(e){e.preventDefault();if(busy)return;show('error',false);
var body={planId:val('plan'),paymentMethod:val('method')};
if(direct()){var d=digits();if(!/^(01|05|07)\\d{8}$/.test(d)){$('error').textContent='Entrez votre numéro Mobile Money à 10 chiffres.';show('error',true);$('phone').focus();return}body.payerPhone='225'+d}
busy=true;sync();
api('POST','portal/'+D.token+'/orders',body,key).then(function(r){
if(!r.ok)return fail(r.status==503?'Paiement en ligne momentanément indisponible.':r.status==429?'Trop de demandes. Patientez une minute.':'Le paiement n\\'a pas pu démarrer. Réessayez.');
location.href=direct()||!r.body.paymentUrl?'../o/'+r.body.orderToken:r.body.paymentUrl
}).catch(function(){fail('Connexion interrompue. Réessayez.',true)})})}`;

const ORDER_JS = `var D=JSON.parse($('data').textContent),o=D.order,t0=Date.now(),timer;
function left(){var m=Math.ceil((new Date(o.expiresAt)-Date.now())/60000);return m>0?'Expire dans '+m+' min':''}
function render(){
$('sub').textContent=o.tenantName+' · '+o.planName+' · '+xof(o.amountXof);
var s=o.status;['pending','paid','ready','gone','failed'].forEach(function(i){show(i,false)});
if(s=='PENDING'){show('pending',true);$('left').textContent=left();if(o.paymentUrl){$('payurl').href=o.paymentUrl;show('payurl',true)}}
else if(s=='PAID'){show('paid',true);$('slow').hidden=Date.now()-t0<120000}
else if(s=='FULFILLED'&&o.ticket){show('ready',true);$('code').textContent=o.ticket.code;var d=o.ticket.password&&o.ticket.password!=o.ticket.code;$('pwd').hidden=!d;if(d)$('pwd').textContent='Mot de passe : '+o.ticket.password}
else if(s=='FULFILLED'){show('gone',true)}
else{show('failed',true);if(o.portalToken)$('retry').href='../p/'+o.portalToken;else show('retry',false)}}
function poll(){if(o.status!='PENDING'&&o.status!='PAID')return;
timer=setTimeout(function(){api('GET','orders/'+D.token).then(function(r){if(r.ok)o=r.body;render();poll()}).catch(poll)},Date.now()-t0<120000?4000:10000)}
$('copy').addEventListener('click',function(){var c=$('code').textContent,b=$('copy');function done(){b.textContent='Code copié'}
if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(c).then(done,function(){});
else{var r=document.createRange();r.selectNodeContents($('code'));var s=getSelection();s.removeAllRanges();s.addRange(r);try{document.execCommand('copy');done()}catch(e){}}});
render();poll();`;

/** Neutralise `<` pour qu'une valeur ne puisse jamais fermer le bloc script. */
function embed(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

function page(nonce: string, title: string, body: string, data?: unknown, js?: string): string {
  const script =
    data === undefined
      ? ''
      : `<script type="application/json" id="data">${embed(data)}</script>
<script nonce="${nonce}">${SHARED_JS}\n${js ?? ''}</script>`;
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<title>${title}</title><style nonce="${nonce}">${CSS}</style></head>
<body><main>${body}</main>${script}</body></html>`;
}

export function portalCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    'img-src data:',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function messagePage(nonce: string, title: string, text: string): string {
  return page(
    nonce,
    title,
    `<div class="card"><div class="icon err" aria-hidden="true">✕</div><h1>${title}</h1><p class="muted">${text}</p></div>`,
  );
}

export function portalPage(nonce: string, token: string, portal: object): string {
  const body = `<header><h1 id="tenant"></h1><div class="muted" id="router"></div></header>
<p id="empty" class="card muted" hidden>Aucun forfait en vente pour le moment. Adressez-vous au gérant.</p>
<form id="form" hidden novalidate>
<fieldset><legend>1. Choisissez votre forfait</legend><div id="plans"></div></fieldset>
<fieldset><legend>2. Payez avec</legend><div id="methods" class="pills"></div></fieldset>
<div id="phonebox" hidden><label class="field" for="phone">Numéro Mobile Money</label>
<div class="tel"><b aria-hidden="true">+225</b><input id="phone" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="14" placeholder="07 00 00 00 00"></div>
<div class="muted">Vous recevrez une demande de validation sur ce numéro.</div></div>
<div id="error" class="alert" role="alert" hidden></div>
<button id="pay" class="btn" type="submit">Payer</button>
<p class="muted center">Paiement sécurisé par Jèko</p></form>`;
  const js = `${PORTAL_JS}\n$('tenant').textContent=D.tenantName;$('router').textContent='WiFi · '+D.routerName;`;
  return page(nonce, 'Acheter un ticket WiFi', body, { token, logos: PAYMENT_LOGOS, ...portal }, js);
}

export function orderPage(nonce: string, token: string, order: object): string {
  const body = `<header><h1>Votre ticket WiFi</h1><div class="muted" id="sub"></div></header>
<div aria-live="polite">
<div id="pending" class="card" hidden><div class="spin" aria-hidden="true"></div><h2>En attente du paiement</h2>
<p class="muted">Validez le paiement sur votre téléphone.</p>
<a id="payurl" class="btn" rel="noopener" hidden>Ouvrir la page de paiement</a>
<p class="muted" id="left"></p><p class="muted">Ne fermez pas cette page.</p></div>
<div id="paid" class="card" hidden><div class="icon ok" aria-hidden="true">✓</div><h2>Paiement reçu</h2>
<p class="muted">Préparation de votre ticket…</p>
<p id="slow" class="muted" hidden>Votre ticket arrive. Gardez cette page ouverte ou montrez-la au gérant.</p></div>
<div id="ready" class="card" hidden><div class="icon ok" aria-hidden="true">✓</div><h2>Votre ticket est prêt</h2>
<div class="code" id="code"></div><p id="pwd" class="muted" hidden></p>
<button id="copy" class="btn ghost" type="button">Copier le code</button>
<p class="muted">Saisissez ce code sur la page de connexion du WiFi. Il reste affiché sur cette page.</p></div>
<div id="gone" class="card" hidden><h2>Ticket déjà remis</h2>
<p class="muted">Ce ticket a été livré et n'est plus affiché ici. En cas de souci, montrez cette page au gérant.</p></div>
<div id="failed" class="card" hidden><div class="icon err" aria-hidden="true">✕</div><h2>Paiement non abouti</h2>
<p class="muted">Si un montant a été débité, montrez cette page au gérant.</p>
<a id="retry" class="btn">Réessayer</a></div>
</div>`;
  return page(nonce, 'Votre ticket WiFi', body, { token, order }, ORDER_JS);
}
