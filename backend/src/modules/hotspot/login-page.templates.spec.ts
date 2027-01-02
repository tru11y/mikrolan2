import { createHash } from 'node:crypto';
import {
  LOGIN_PAGE_FILE_MAX_BYTES,
  LOGIN_PAGE_TEMPLATES,
  renderLoginPage,
  renderLoginPagePreview,
  type LoginPageTemplateId,
} from './login-page.templates';
import { PREMIUM_TEMPLATES } from './login-page.premium';

const PAY_URL = 'https://pay.mikrolan.net/p/' + 'p'.repeat(32);

function render(template: LoginPageTemplateId = 'classique', payUrl: string | null = PAY_URL) {
  return renderLoginPage({ template, hotspotName: 'Maquis Chez Tantie', payUrl });
}

function html(template: LoginPageTemplateId = 'classique', payUrl: string | null = PAY_URL): string {
  return render(template, payUrl).find((f) => f.name === 'login.html')?.content ?? '';
}

/** Extrait le `md5` embarqué pour le comparer à l'implémentation de référence. */
function embeddedMd5(): (input: string) => string {
  const js = render().find((f) => f.name.endsWith('.js'))?.content ?? '';
  const start = js.indexOf('function md5(s)');
  const end = js.indexOf('return out}', start) + 'return out}'.length;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function(`${js.slice(start, end)};return md5;`)() as (input: string) => string;
}

describe('renderLoginPage', () => {
  it('propose trois modèles premium et cinq simples', () => {
    expect(LOGIN_PAGE_TEMPLATES).toHaveLength(8);
  });

  it.each(LOGIN_PAGE_TEMPLATES)('%s : garde le formulaire de connexion RouterOS', (template) => {
    const page = html(template);
    expect(page).toContain('<form name="login" action="$(link-login-only)" method="post">');
    expect(page).toContain('name="dst" value="$(link-orig)"');
    expect(page).toContain('name="username"');
    expect(page).toContain('name="password"');
    expect(page).toContain('$(if error)');
    expect(page).toContain("$(if trial == 'yes')");
    expect(page).toContain("var CHAP=$(if chap-id)['$(chap-id)','$(chap-challenge)']$(else)null$(endif);");
  });

  it.each(LOGIN_PAGE_TEMPLATES)('%s : rien ne vient d\'ailleurs que du routeur', (template) => {
    const files = render(template, null);
    const names = files.map((f) => f.name);
    for (const file of files) {
      expect(file.content).not.toMatch(/https?:\/\//);
      expect(file.content).not.toMatch(/url\(/);
    }
    const page = html(template, null);
    const referenced = [...page.matchAll(/(?:href|src)="([^"$]+)"/g)].map((m) => m[1]);
    expect(referenced).toHaveLength(2);
    for (const ref of referenced) expect(names).toContain(ref);
    expect(names[names.length - 1]).toBe('login.html');
  });

  it.each(LOGIN_PAGE_TEMPLATES)('%s : chaque fichier est relisible par un routeur (ASCII, petit)', (template) => {
    const files = renderLoginPage({
      template,
      hotspotName: 'Wi‑Fi Éléphant d\'Afrique — Côté Lagune 🌴 Abidjan',
      payUrl: PAY_URL,
    });
    for (const file of files) {
      expect(file.content).toMatch(/^[\t\n\x20-\x7e]*$/);
      expect(Buffer.byteLength(file.content, 'utf8')).toBeLessThan(LOGIN_PAGE_FILE_MAX_BYTES);
    }
  });

  it('les fichiers annexes portent le nom de leur contenu', () => {
    const [nuit, soleil] = [render('nuit'), render('soleil')];
    const css = (files: typeof nuit) => files.find((f) => f.name.endsWith('.css'));
    const js = (files: typeof nuit) => files.find((f) => f.name.endsWith('.js'));
    expect(css(nuit)?.name).toMatch(/^ml-[0-9a-f]{8}\.css$/);
    expect(css(nuit)?.name).not.toBe(css(soleil)?.name);
    expect(js(nuit)?.name).toBe(js(soleil)?.name);
  });

  it('affiche le bouton « Payer ici » vers le portail', () => {
    expect(html()).toContain(`<a class="btn pay" href="${PAY_URL}">Payer ici</a>`);
  });

  it('sans portail, pas de bouton de paiement', () => {
    expect(html('classique', null)).not.toContain('Payer ici');
  });

  it.each(['http://pay.mikrolan.net/p/x', 'javascript:alert(1)', 'pas une url', 'https://x.test/$(mac)'])(
    'ignore un lien de paiement douteux : %s',
    (payUrl) => {
      expect(html('classique', payUrl)).not.toContain('Payer ici');
    },
  );

  it("neutralise le nom de l'opérateur (HTML et variables RouterOS)", () => {
    const page =
      renderLoginPage({
        template: 'nuit',
        hotspotName: '<script>alert(1)</script> $(password) Café',
        payUrl: null,
      }).find((f) => f.name === 'login.html')?.content ?? '';
    expect(page).not.toContain('<script>alert(1)');
    expect(page).not.toContain('$(password)');
    expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt; (password) Caf&#233;');
  });

  it('md5 embarqué conforme (réponse CHAP)', () => {
    const md5 = embeddedMd5();
    const samples = [
      '',
      'a',
      'abc',
      'message digest',
      // Longueurs autour des frontières de bloc (55, 56, 63, 64, 65 octets).
      'x'.repeat(55),
      'x'.repeat(56),
      'x'.repeat(63),
      'x'.repeat(64),
      'x'.repeat(65),
      // Forme réelle : identifiant CHAP (1 octet) + code + défi binaire de 16 octets.
      '\u00a7' + 'K7P2M9QX' + String.fromCharCode(...Array.from({ length: 16 }, (_, i) => (i * 37 + 200) % 256)),
    ];
    for (const sample of samples) {
      expect(md5(sample)).toBe(createHash('md5').update(Buffer.from(sample, 'latin1')).digest('hex'));
    }
  });
});

describe('renderLoginPagePreview', () => {
  it.each(LOGIN_PAGE_TEMPLATES)('%s : un seul document, sans variable RouterOS', (template) => {
    const page = renderLoginPagePreview({ template, hotspotName: 'Chez Tantie', payUrl: PAY_URL });
    expect(page).not.toContain('$(');
    expect(page).not.toMatch(/<link\b|<script[^>]+src=/);
    expect(page).toContain('var CHAP=null;');
    expect(page).toMatch(/Payer (ici|en ligne)/);
  });
});

describe('modèles premium', () => {
  const offers = Array.from({ length: 8 }, (_, i) => ({
    id: `d1a7b2c4-5e6f-4a8b-9c0d-1e2f3a4b5c6${i}`,
    name: `Forfait \u00e9t\u00e9 $(mac) <${i}>`,
    priceXof: 100 * (i + 1),
  }));

  it.each(PREMIUM_TEMPLATES)('%s : onglet compte, forfaits et liens présélectionnés', (template) => {
    const page =
      renderLoginPage({ template, hotspotName: 'Chez Tantie', payUrl: PAY_URL, offers }).find(
        (f) => f.name === 'login.html',
      )?.content ?? '';
    expect(page).toContain('Mon compte');
    expect(page).toContain(`href="${PAY_URL}?plan=${offers[0].id}"`);
    expect(page).toContain(`href="${PAY_URL}">Payer en ligne</a>`);
    expect(page).not.toContain('<0>');
    expect(page.match(/\$\(mac\)/g)).toBeNull();
    expect(Buffer.byteLength(page, 'utf8')).toBeLessThan(LOGIN_PAGE_FILE_MAX_BYTES);
  });

  it.each(PREMIUM_TEMPLATES)('%s : applique les réglages de l\'opérateur', (template) => {
    const files = renderLoginPage({
      template,
      hotspotName: 'Chez Tantie',
      payUrl: PAY_URL,
      offers,
      message: 'Akou\u00e9do $(mac)',
      phone: '05 04 62 77 40',
      color: '#ffee00',
      showPlans: false,
      showAccount: false,
    });
    const page = files.find((f) => f.name === 'login.html')?.content ?? '';
    const css = files.find((f) => f.name.endsWith('.css'))?.content ?? '';
    expect(page).toContain('Akou&#233;do (mac)');
    expect(page).toContain('05 04 62 77 40');
    expect(page).not.toContain('?plan=');
    expect(page).not.toContain('Mon compte');
    expect(page).toContain('name="password"');
    expect(css).toContain('--a:#ffee00;--oa:#111');
    expect(Buffer.byteLength(css, 'utf8')).toBeLessThan(LOGIN_PAGE_FILE_MAX_BYTES);
  });

  it.each(PREMIUM_TEMPLATES)('%s : sans portail, ni forfaits ni paiement', (template) => {
    const page = renderLoginPagePreview({ template, hotspotName: 'x', payUrl: null, offers });
    expect(page).not.toContain('Payer en ligne');
    expect(page).not.toContain('?plan=');
  });
});
