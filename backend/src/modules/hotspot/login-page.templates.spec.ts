import { createHash } from 'node:crypto';
import {
  LOGIN_PAGE_TEMPLATES,
  renderLoginPage,
  type LoginPageTemplateId,
} from './login-page.templates';

const PAY_URL = 'https://pay.mikrolan.net/p/' + 'p'.repeat(32);

function render(template: LoginPageTemplateId = 'classique', payUrl: string | null = PAY_URL) {
  return renderLoginPage({ template, hotspotName: 'Maquis Chez Tantie', payUrl });
}

/** Extrait le `md5` embarqué pour le comparer à l'implémentation de référence. */
function embeddedMd5(): (input: string) => string {
  const html = render();
  const start = html.indexOf('function md5(s)');
  const end = html.indexOf('return out}', start) + 'return out}'.length;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  return new Function(`${html.slice(start, end)};return md5;`)() as (input: string) => string;
}

describe('renderLoginPage', () => {
  it('propose cinq modèles', () => {
    expect(LOGIN_PAGE_TEMPLATES).toHaveLength(5);
  });

  it.each(LOGIN_PAGE_TEMPLATES)('%s : garde le formulaire de connexion RouterOS', (template) => {
    const html = render(template);
    expect(html).toContain('<form name="login" action="$(link-login-only)" method="post">');
    expect(html).toContain('name="dst" value="$(link-orig)"');
    expect(html).toContain('name="username"');
    expect(html).toContain('name="password"');
    expect(html).toContain('$(if error)');
    expect(html).toContain("$(if trial == 'yes')");
  });

  it.each(LOGIN_PAGE_TEMPLATES)('%s : aucune ressource externe (client sans internet)', (template) => {
    const html = render(template, null);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<(link|img|iframe)\b/);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/url\(/);
  });

  it.each(LOGIN_PAGE_TEMPLATES)('%s : tient dans 8 Ko', (template) => {
    expect(Buffer.byteLength(render(template), 'utf8')).toBeLessThan(8192);
  });

  it('affiche le bouton « Payer ici » vers le portail', () => {
    expect(render()).toContain(`<a class="btn pay" href="${PAY_URL}">Payer ici</a>`);
  });

  it('sans portail, pas de bouton de paiement', () => {
    expect(render('classique', null)).not.toContain('Payer ici');
  });

  it.each(['http://pay.mikrolan.net/p/x', 'javascript:alert(1)', 'pas une url', 'https://x.test/$(mac)'])(
    'ignore un lien de paiement douteux : %s',
    (payUrl) => {
      expect(render('classique', payUrl)).not.toContain('Payer ici');
    },
  );

  it("neutralise le nom de l'opérateur (HTML et variables RouterOS)", () => {
    const html = renderLoginPage({
      template: 'nuit',
      hotspotName: '<script>alert(1)</script> $(password)',
      payUrl: null,
    });
    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('$(password)');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; (password)');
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
      '§' + 'K7P2M9QX' + String.fromCharCode(...Array.from({ length: 16 }, (_, i) => (i * 37 + 200) % 256)),
    ];
    for (const sample of samples) {
      expect(md5(sample)).toBe(createHash('md5').update(Buffer.from(sample, 'latin1')).digest('hex'));
    }
  });
});
