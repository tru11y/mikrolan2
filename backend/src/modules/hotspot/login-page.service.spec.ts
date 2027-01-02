import { ManagementMode, Prisma } from '@prisma/client';
import { tenantStore } from '../../common/context/tenant-context';
import { ErrorCode } from '../../common/error-codes';
import { deployLoginPage, restoreLoginPage } from '../../common/routeros/hotspot.ops';
import { LoginPageService } from './login-page.service';

jest.mock('../../common/routeros/hotspot.ops', () => ({
  ...jest.requireActual('../../common/routeros/hotspot.ops'),
  deployLoginPage: jest.fn(),
  restoreLoginPage: jest.fn(),
}));

const deployOp = deployLoginPage as jest.MockedFunction<typeof deployLoginPage>;
const restoreOp = restoreLoginPage as jest.MockedFunction<typeof restoreLoginPage>;

const ROUTER_ID = '3f2b8c1e-9d4a-4f6b-8a2c-1e5d7f9b0c3a';
const PORTAL_TOKEN = 'p'.repeat(32);
const STATE = {
  template: 'nuit',
  title: 'Chez Tantie',
  server: 'hotspot1',
  directory: 'flash/mikrolan-login',
  previousDirectory: 'flash/hotspot',
  withPayButton: true,
  deployedAt: '2026-12-12T08:00:00.000Z',
};

function build(overrides: { router?: Record<string, unknown> | null; baseUrl?: string; hosts?: string[] } = {}) {
  const router =
    overrides.router === null
      ? null
      : {
          mode: ManagementMode.REMOTE,
          portalToken: PORTAL_TOKEN,
          loginPage: null,
          tenant: { name: 'Open +' },
          ...overrides.router,
        };
  const prisma = {
    plan: { findMany: jest.fn().mockResolvedValue([]) },
    router: {
      findFirst: jest.fn().mockResolvedValue(router),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const config = {
    get: jest.fn((key: string) =>
      key === 'PORTAL_BASE_URL' ? (overrides.baseUrl ?? 'https://pay.mikrolan.net') : (overrides.hosts ?? []),
    ),
  };
  const remote = { run: jest.fn(async (_id: string, fn: (c: unknown) => unknown) => fn({})) };
  const subscriptions = { assertOnlineTicketSales: jest.fn().mockResolvedValue(undefined) };
  const eventLog = { success: jest.fn().mockResolvedValue(undefined) };
  const service = new LoginPageService(
    prisma as never,
    config as never,
    remote as never,
    subscriptions as never,
    eventLog as never,
  );
  return { service, prisma, remote, subscriptions };
}

/** Jeton de retrait, lu dans l'adresse donnée au routeur. */
function tokenOf(opts: { files: { url: string }[] }): string {
  return opts.files[0].url.split('/').slice(-2)[0];
}

/** Les appels passent par le contexte du tenant, comme derrière le TenantGuard. */
function asTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantStore.run({ ctx: { tenantId: 't1', userId: 'u1' } } as never, fn);
}

beforeEach(() => {
  deployOp.mockReset().mockResolvedValue({ directory: 'flash/mikrolan-login', previousDirectory: 'flash/hotspot' });
  restoreOp.mockReset().mockResolvedValue(undefined);
});

describe('LoginPageService.deploy', () => {
  it('sans réglage, reprend le nom du routeur et ne retient que les choix saisis', async () => {
    const { service, prisma } = build({ router: { alias: 'Jambo Akouedo' } });

    await asTenant(() =>
      service.deploy(ROUTER_ID, { server: 'hotspot1', template: 'pass', phone: '0504627740' }),
    );

    expect(prisma.router.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          loginPage: expect.objectContaining({
            title: 'Jambo Akouedo',
            custom: { phone: '0504627740' },
          }),
        },
      }),
    );
  });

  it('publie la page, ouvre les hôtes de paiement et retient le dossier précédent', async () => {
    const { service, prisma } = build({ hosts: ['checkout.jeko.africa'] });

    const status = await asTenant(() => service.deploy(ROUTER_ID, { server: 'hotspot1', template: 'nuit' }));

    const opts = deployOp.mock.calls[0][1];
    expect(opts.files).toHaveLength(3);
    expect(opts.files[2].url).toMatch(/^https:\/\/pay\.mikrolan\.net\/public\/login-pages\/[A-Za-z0-9_-]{32}\/login\.html$/);
    expect(opts.walledGardenHosts).toEqual(['pay.mikrolan.net', 'checkout.jeko.africa']);
    expect(prisma.router.updateMany).toHaveBeenCalledWith({
      where: { id: ROUTER_ID, tenantId: 't1' },
      data: {
        loginPage: expect.objectContaining({
          template: 'nuit',
          title: 'Open +',
          directory: 'flash/mikrolan-login',
          previousDirectory: 'flash/hotspot',
          withPayButton: true,
        }),
      },
    });
    expect(status.templates).toHaveLength(8);
  });

  it('le routeur retire exactement les fichiers annoncés, chacun une seule fois', async () => {
    const { service } = build();
    const served: (string | null)[] = [];
    deployOp.mockImplementation(async (_c, opts) => {
      for (const file of opts.files) served.push(service.take(tokenOf(opts), file.name));
      expect(service.take(tokenOf(opts), 'login.html')).toBeNull();
      return { directory: 'mikrolan-login', previousDirectory: 'hotspot' };
    });

    await asTenant(() => service.deploy(ROUTER_ID, { server: 'hotspot1', template: 'wax', title: 'Chez Tantie' }));

    expect(served).toEqual(deployOp.mock.calls[0][1].files.map((f) => f.content));
    expect(served[2]).toContain('Chez Tantie');
    expect(served[2]).toContain(`https://pay.mikrolan.net/p/${PORTAL_TOKEN}`);
    expect(service.take(tokenOf(deployOp.mock.calls[0][1]), 'ml-inconnu.css')).toBeNull();
  });

  it('portail fermé : page sans bouton de paiement, aucun hôte ouvert', async () => {
    const { service } = build({ router: { portalToken: null } });
    let served: string | null = null;
    deployOp.mockImplementation(async (_c, opts) => {
      served = service.take(tokenOf(opts), 'login.html');
      return { directory: 'mikrolan-login', previousDirectory: 'hotspot' };
    });

    await asTenant(() => service.deploy(ROUTER_ID, { server: 'hotspot1', template: 'classique' }));

    expect(served).not.toContain('Payer ici');
    expect(deployOp.mock.calls[0][1].walledGardenHosts).toEqual([]);
  });

  it("changement de modèle : garde le dossier d'origine déjà retenu", async () => {
    const { service, prisma } = build({ router: { loginPage: STATE } });
    deployOp.mockResolvedValue({ directory: 'flash/mikrolan-login', previousDirectory: null });

    await asTenant(() => service.deploy(ROUTER_ID, { server: 'hotspot1', template: 'soleil' }));

    expect(prisma.router.updateMany.mock.calls[0][0].data.loginPage).toMatchObject({
      template: 'soleil',
      previousDirectory: 'flash/hotspot',
    });
  });

  it("état perdu et routeur déjà sur notre dossier : retour prévu sur le dossier d'usine", async () => {
    const { service, prisma } = build();
    deployOp.mockResolvedValue({ directory: 'flash/mikrolan-login', previousDirectory: null });

    await asTenant(() => service.deploy(ROUTER_ID, { server: 'hotspot1', template: 'soleil' }));

    expect(prisma.router.updateMany.mock.calls[0][0].data.loginPage.previousDirectory).toBe('flash/hotspot');
  });

  it('échec sur le routeur : rien enregistré, lien de retrait révoqué', async () => {
    const { service, prisma } = build();
    deployOp.mockRejectedValue(new Error('fetch failed'));

    await expect(
      asTenant(() => service.deploy(ROUTER_ID, { server: 'hotspot1', template: 'nuit' })),
    ).rejects.toThrow('fetch failed');
    expect(prisma.router.updateMany).not.toHaveBeenCalled();
    expect(service.take(tokenOf(deployOp.mock.calls[0][1]), 'login.html')).toBeNull();
  });

  it('sans droit à la vente en ligne : refus avant tout contact avec le routeur', async () => {
    const { service, subscriptions, remote } = build();
    subscriptions.assertOnlineTicketSales.mockRejectedValue(new Error('not entitled'));

    await expect(
      asTenant(() => service.deploy(ROUTER_ID, { server: 'hotspot1', template: 'nuit' })),
    ).rejects.toThrow('not entitled');
    expect(remote.run).not.toHaveBeenCalled();
  });

  it.each([
    ['routeur en gestion locale', { router: { mode: ManagementMode.LOCAL } }, ErrorCode.ROUTER_CREDS_MISSING],
    ['portail public non configuré', { baseUrl: '' }, ErrorCode.PORTAL_UNAVAILABLE],
    ["routeur d'un autre compte", { router: null }, ErrorCode.ROUTER_NOT_FOUND],
  ])('%s : refusé', async (_label, overrides, errorCode) => {
    const { service, remote } = build(overrides);

    await expect(
      asTenant(() => service.deploy(ROUTER_ID, { server: 'hotspot1', template: 'nuit' })),
    ).rejects.toMatchObject({ errorCode });
    expect(remote.run).not.toHaveBeenCalled();
  });
});

describe('LoginPageService.restore', () => {
  it("remet le dossier d'origine et efface l'état", async () => {
    const { service, prisma } = build({ router: { loginPage: STATE } });

    await asTenant(() => service.restore(ROUTER_ID));

    expect(restoreOp.mock.calls[0][1]).toEqual({ serverName: 'hotspot1', previousDirectory: 'flash/hotspot' });
    expect(prisma.router.updateMany).toHaveBeenCalledWith({
      where: { id: ROUTER_ID, tenantId: 't1' },
      data: { loginPage: Prisma.DbNull },
    });
  });

  it('rien en service : refus sans toucher au routeur', async () => {
    const { service, remote } = build();

    await expect(asTenant(() => service.restore(ROUTER_ID))).rejects.toMatchObject({
      errorCode: ErrorCode.LOGIN_PAGE_NOT_DEPLOYED,
    });
    expect(remote.run).not.toHaveBeenCalled();
  });
});

describe('LoginPageService.status', () => {
  it("signale une page à republier quand le portail a changé d'état", async () => {
    const { service } = build({ router: { loginPage: STATE, portalToken: null } });

    await expect(asTenant(() => service.status(ROUTER_ID))).resolves.toMatchObject({
      current: { template: 'nuit', title: 'Chez Tantie' },
      payButton: false,
      outdated: true,
    });
  });

  it('état illisible en base : traité comme page d\'origine', async () => {
    const { service } = build({ router: { loginPage: { template: 'inconnu' } } });

    await expect(asTenant(() => service.status(ROUTER_ID))).resolves.toMatchObject({
      current: null,
      outdated: false,
    });
  });
});

describe('LoginPageService.preview', () => {
  it('rend la page sans variable RouterOS restante', async () => {
    const { service } = build();

    const { html } = await asTenant(() => service.preview(ROUTER_ID, { template: 'lagune' }));

    expect(html).toContain('Open +');
    expect(html).toContain('Payer ici');
    expect(html).not.toContain('$(');
  });
});
