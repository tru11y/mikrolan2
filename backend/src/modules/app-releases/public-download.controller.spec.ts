import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { NO_ENVELOPE_KEY } from '../../common/decorators/no-envelope.decorator';
import { AppReleasesService } from './app-releases.service';
import { PublicDownloadController } from './public-download.controller';
import { PrismaService } from '../../prisma/prisma.service';

const release = {
  versionName: '1.1.6',
  versionCode: 41,
  fileSize: 86_635_875,
  publishedAt: new Date('2026-10-26T12:20:33Z'),
  sha256: 'a'.repeat(64),
  downloadUrl: 'https://bucket.s3.eu-west-3.amazonaws.com/releases/android/mikrolan-41.apk?X-Amz-Signature=abc',
};

describe('PublicDownloadController', () => {
  let app: NestFastifyApplication;
  const latestForTenant = jest.fn();
  const findConfig = jest.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PublicDownloadController],
      providers: [
        { provide: AppReleasesService, useValue: { latestForTenant } },
        { provide: PrismaService, useValue: { platformConfig: { findUnique: findConfig } } },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    latestForTenant.mockReset();
    findConfig.mockReset().mockResolvedValue(null);
  });

  it('est public et sans enveloppe JSON', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, PublicDownloadController)).toBe(true);
    expect(Reflect.getMetadata(NO_ENVELOPE_KEY, PublicDownloadController)).toBe(true);
  });

  it('GET /download : page complète (accroche, bouton, version, taille, date, étapes, pied légal)', async () => {
    latestForTenant.mockResolvedValue(release);
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toContain('Pilotez vos hotspots MikroTik comme un opérateur.');
    expect(res.body).toContain('href="download/apk"');
    expect(res.body).toContain('Télécharger pour Android');
    expect(res.body).toContain('Version 1.1.6');
    expect(res.body).toContain('82,6 Mo');
    expect(res.body).toContain('publiée le 26 octobre 2026');
    expect(res.body).toContain('Installer en 4 étapes');
    expect(res.body).toContain('Télécharger quand même');
    expect(res.body).toContain('Analyser l’appli');
    expect(res.body).not.toContain('mikrolan.apk');
    expect(res.body).toContain('href="download/conditions"');
    expect(res.body).toContain('href="download/confidentialite"');
    expect(res.body).toContain('href="download/acces-distant"');
    expect(res.body).toContain('<meta name="viewport"');
  });

  it('GET /download : aucun script, aucune ressource externe, aucun secret, CSP stricte', async () => {
    latestForTenant.mockResolvedValue(release);
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.body).not.toContain('<script');
    expect(res.body).not.toMatch(/(src|href)="https?:/);
    expect(res.body).not.toContain('X-Amz-Signature');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).not.toContain('script-src');
  });

  it('GET /download : bouton WhatsApp quand le numéro est configuré', async () => {
    latestForTenant.mockResolvedValue(release);
    findConfig.mockResolvedValue({ key: 'support_whatsapp', value: '+225 07 00 00 00 00' });
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.body).toContain('href="https://wa.me/2250700000000"');
    expect(res.body).toContain('Écrire sur WhatsApp');
  });

  it('GET /download : pas de WhatsApp si le numéro est invalide, la page reste servie', async () => {
    latestForTenant.mockResolvedValue(release);
    findConfig.mockResolvedValue({ key: 'support_whatsapp', value: 'abc' });
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('wa.me');
    expect(res.body).toContain('Parler à l’équipe');
  });

  it('GET /download : la page reste servie si la configuration de contact est en panne', async () => {
    latestForTenant.mockResolvedValue(release);
    findConfig.mockRejectedValue(new Error('db'));
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('wa.me');
    expect(res.body).toContain('Pilotez vos hotspots MikroTik');
  });

  it('GET /download : aucun prix, aucun palier, aucune mention de devis', async () => {
    latestForTenant.mockResolvedValue(release);
    findConfig.mockResolvedValue({ key: 'support_whatsapp', value: '+225 07 00 00 00 00' });
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.body).not.toMatch(/FCFA|XOF/);
    expect(res.body).not.toMatch(/\/\s?mois|par mois|Tarifs|devis/i);
    expect(res.body).not.toMatch(/Essentiel|Avanc[ée]|Entreprise/);
    // L'essai et la gratuité locale restent annoncés, sans montant.
    expect(res.body).toContain('7 jours d’essai');
    expect(res.body).toContain('gratuite, sans limite de durée');
  });

  it('GET /download : les 4 piliers et la preuve technique sont présents', async () => {
    latestForTenant.mockResolvedValue(release);
    const res = await app.inject({ method: 'GET', url: '/download' });
    for (const p of ['Vendre', 'Contrôler', 'Superviser', 'Grandir']) expect(res.body).toContain(`<h3>${p}</h3>`);
    expect(res.body).toContain('RADIUS');
    expect(res.body).toContain('WIREGUARD');
    expect(res.body).toContain('ROUTEROS 6 &amp; 7');
    expect(res.body).toContain('Vérificateurs de tickets');
    expect(res.body).toContain('BIENTÔT');
  });

  it('GET /download : empreinte SHA-256 affichée quand elle est en base', async () => {
    latestForTenant.mockResolvedValue(release);
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.body).toContain('SHA-256 du fichier');
    expect(res.body).toContain('a'.repeat(64));
  });

  it('GET /download : bloc d’empreintes totalement absent si le SHA-256 est vide', async () => {
    latestForTenant.mockResolvedValue({ ...release, sha256: null });
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('SHA-256');
    expect(res.body).not.toContain('Empreintes de vérification');
    expect(res.body).toContain('href="download/apk"');
  });

  it('GET /download : mention de périmètre en pied de page, aucune section réglementaire', async () => {
    latestForTenant.mockResolvedValue(release);
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.body).toContain('ne fournit aucun accès à Internet et ne revend aucune connectivité');
    expect(res.body).toContain('doit détenir les autorisations requises');
    expect(res.body).toContain('n’est pas affilié à Mikrotikls SIA');
    expect(res.body).not.toMatch(/conformit[ée]|r[ée]gulateur|ARTCI/i);
  });

  it('GET /download : silence public sur le paiement en ligne', async () => {
    latestForTenant.mockResolvedValue(release);
    findConfig.mockResolvedValue({ key: 'support_whatsapp', value: '+225 07 00 00 00 00' });
    const res = await app.inject({ method: 'GET', url: '/download' });
    // La seule formulation autorisée, une fois, dans la liste des fonctionnalités.
    expect(res.body).toContain('Paiement en ligne — bientôt disponible.');
    for (const banned of [
      /j[eè]ko/i,
      /mobile\s?money/i,
      /\bwave\b/i,
      /orange\s?money/i,
      /\bMTN\b/,
      /\bMoov\b/i,
      /\bDjamo\b/i,
      /\bVisa\b/i,
      /passerelle/i,
      /api de paiement/i,
      /webhook/i,
      /commission/i,
      /compte marchand/i,
      /cl[ée]s? marchande/i,
    ]) {
      expect(res.body).not.toMatch(banned);
    }
  });

  it('GET /download : vocabulaire interdit absent de la page', async () => {
    latestForTenant.mockResolvedValue(release);
    const res = await app.inject({ method: 'GET', url: '/download' });
    for (const banned of [
      /wifi\s?zone/i,
      /zone\s?wifi/i,
      /vendre du wifi/i,
      /revendre la connexion/i,
      /gagner de l.argent/i,
    ]) {
      expect(res.body).not.toMatch(banned);
    }
  });

  it('GET /download : lien iPhone (TestFlight) quand il est configuré et valide', async () => {
    latestForTenant.mockResolvedValue(release);
    findConfig.mockImplementation(({ where }: { where: { key: string } }) =>
      where.key === 'ios_testflight_url'
        ? Promise.resolve({ key: where.key, value: 'https://testflight.apple.com/join/abc123' })
        : Promise.resolve(null),
    );
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.body).toContain('href="https://testflight.apple.com/join/abc123"');
    expect(res.body).toContain('Télécharger pour iPhone');
    expect(res.body).not.toContain('arrive bientôt');
  });

  it('GET /download : « bientôt » sur iPhone tant que le lien est absent ou hors TestFlight/App Store', async () => {
    latestForTenant.mockResolvedValue(release);
    findConfig.mockImplementation(({ where }: { where: { key: string } }) =>
      where.key === 'ios_testflight_url'
        ? Promise.resolve({ key: where.key, value: 'https://evil.example.com/x' })
        : Promise.resolve(null),
    );
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.body).toContain('La version iPhone arrive bientôt.');
    expect(res.body).not.toContain('evil.example.com');
    expect(res.body).not.toContain('Télécharger pour iPhone');
  });

  it('GET /download : le nom de version est échappé', async () => {
    latestForTenant.mockResolvedValue({ ...release, versionName: '<img src=x onerror=alert(1)>', sha256: null });
    const res = await app.inject({ method: 'GET', url: '/download' });
    expect(res.body).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(res.body).not.toContain('<img src=x');
  });

  it("GET /download/apk : redirige (302) vers l'URL signée, sans mise en cache", async () => {
    latestForTenant.mockResolvedValue(release);
    const res = await app.inject({ method: 'GET', url: '/download/apk' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(release.downloadUrl);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('aucune release active : 503 sur la page comme sur le fichier', async () => {
    latestForTenant.mockRejectedValue(new Error('aucune release'));
    const page = await app.inject({ method: 'GET', url: '/download' });
    const apk = await app.inject({ method: 'GET', url: '/download/apk' });
    expect(page.statusCode).toBe(503);
    expect(page.body).toContain('momentanément indisponible');
    expect(apk.statusCode).toBe(503);
    expect(apk.headers.location).toBeUndefined();
  });

  it('stockage indisponible (URL absente) : 503, pas de redirection', async () => {
    latestForTenant.mockResolvedValue({ ...release, downloadUrl: null });
    const res = await app.inject({ method: 'GET', url: '/download/apk' });
    expect(res.statusCode).toBe(503);
    expect(res.headers.location).toBeUndefined();
  });

  it.each([
    ['/download/conditions', 'Conditions Générales'],
    ['/download/confidentialite', 'confidentialité'],
    ['/download/acces-distant', 'accès'],
  ])('%s : texte légal servi en HTML, sans dépendre d’une release', async (url, needle) => {
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body.toLowerCase()).toContain(needle.toLowerCase());
    expect(latestForTenant).not.toHaveBeenCalled();
  });

  it('les liens internes des textes légaux restent sur le site (plus de /api/legal)', async () => {
    const pages = await Promise.all(
      ['/download/conditions', '/download/confidentialite', '/download/acces-distant'].map((url) =>
        app.inject({ method: 'GET', url }),
      ),
    );
    for (const p of pages) expect(p.body).not.toContain('/api/legal/');
    expect(pages[0].body).toContain('href="confidentialite"');
  });
});
