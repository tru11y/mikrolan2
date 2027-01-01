import { VoucherStatus, RouterLinkAuthMode } from '@prisma/client';
import { RadiusService } from './radius.service';
import type { AuthorizeDto } from './dto/radius.schemas';

const NAS = { routerId: 'router-1', tenantId: 'tenant-1' };

const mockPrisma: Record<string, any> = {
  voucher: { findFirst: jest.fn() },
  session: { aggregate: jest.fn(), count: jest.fn() },
};
const mockEvents = { publish: jest.fn() };
const mockNotifications = { sendPushToTenant: jest.fn() };
const mockConfig = { get: jest.fn().mockReturnValue(30) };
const mockCoa = { disconnectVoucherEverywhere: jest.fn() };
const mockActiveDisconnect = { disconnectVoucherEverywhere: jest.fn(), disconnectLinkEverywhere: jest.fn() };
const mockEventLog = { warning: jest.fn() };

function buildService(): RadiusService {
  const service = new RadiusService(
    mockPrisma as any,
    mockEvents as any,
    mockNotifications as any,
    mockConfig as any,
    mockCoa as any,
    mockActiveDisconnect as any,
    mockEventLog as any,
  );
  jest.spyOn(service, 'resolveNas').mockResolvedValue(NAS);
  return service;
}

// 10 Mo de quota = 10 485 760 octets.
const baseVoucher = (overrides: Record<string, any> = {}) => ({
  id: 'voucher-1',
  code: 'ABC123',
  tenantId: 'tenant-1',
  routerId: 'router-1',
  linkId: null,
  status: VoucherStatus.GENERATED,
  mikrotikId: 'mt-1',
  radiusDistributable: true,
  usedAt: null,
  plan: {
    priceXof: 500,
    durationMinutes: 60,
    dataLimitMb: 10,
    uploadKbps: 1000,
    downloadKbps: 2000,
    sharedUsers: 2,
  },
  link: null,
  ...overrides,
});

const authDto = (over: Partial<AuthorizeDto> = {}): AuthorizeDto =>
  ({ 'User-Name': 'ABC123', 'NAS-IP-Address': '10.20.0.2', ...over }) as AuthorizeDto;

beforeEach(() => {
  jest.clearAllMocks();
  mockConfig.get.mockReturnValue(30);
  mockPrisma.session.aggregate.mockResolvedValue({ _sum: { bytesIn: 0n, bytesOut: 0n } });
  mockPrisma.session.count.mockResolvedValue(0);
});

describe('RadiusService.authorize', () => {
  it('Reject : ticket coupé de force (expiresAt passé) malgré une durée restante', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(
      baseVoucher({ status: VoucherStatus.ACTIVE, usedAt: new Date(), expiresAt: new Date(Date.now() - 1000) }),
    );
    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Reject');
  });

  it('Accept : Total-Limit = quota - usedBytes, Session-Timeout, Rate-Limit, Interim', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(baseVoucher());
    // Déjà 1 Mo consommé sur une autre session.
    mockPrisma.session.aggregate.mockResolvedValue({
      _sum: { bytesIn: 500_000n, bytesOut: 548_576n },
    });

    const reply = await service.authorize(authDto());

    expect(reply['control:Auth-Type']).toBe('Accept');
    expect(reply).toMatchObject({
      'reply:Session-Timeout': 60 * 60,
      'reply:Mikrotik-Total-Limit': (10n * 1024n * 1024n - 1_048_576n).toString(),
      'reply:Mikrotik-Rate-Limit': '1000k/2000k',
      'reply:Port-Limit': 2,
      'reply:Acct-Interim-Interval': 30,
    });
  });

  it('Accept sous la limite de connexions simultanées : renvoie Port-Limit = sharedUsers', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(baseVoucher({ plan: { priceXof: 500, durationMinutes: 60, dataLimitMb: null, uploadKbps: null, downloadKbps: null, sharedUsers: 3 } }));
    mockPrisma.session.count.mockResolvedValue(2); // 2 sessions ailleurs < 3

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Accept');
    expect(reply).toMatchObject({ 'reply:Port-Limit': 3 });
  });

  it('Reject : limite de connexions simultanées atteinte (count central >= sharedUsers)', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(baseVoucher({ plan: { priceXof: 500, durationMinutes: 60, dataLimitMb: null, uploadKbps: null, downloadKbps: null, sharedUsers: 2 } }));
    mockPrisma.session.count.mockResolvedValue(2); // déjà 2 ailleurs

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Reject');
    expect(mockEventLog.warning).toHaveBeenCalledWith(
      expect.anything(),
      'Voucher',
      undefined,
      expect.objectContaining({ reason: 'SIMULTANEOUS_USE' }),
      expect.objectContaining({ tenantId: 'tenant-1' }),
    );
  });

  it('sharedUsers = 1 : une 2e connexion (1 session ailleurs) est rejetée', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(baseVoucher({ plan: { priceXof: 500, durationMinutes: 60, dataLimitMb: null, uploadKbps: null, downloadKbps: null, sharedUsers: 1 } }));
    mockPrisma.session.count.mockResolvedValue(1);

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Reject');
  });

  it('exclut le routeur demandeur du comptage (reconnexion sur le même NAS)', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(baseVoucher({ plan: { priceXof: 500, durationMinutes: 60, dataLimitMb: null, uploadKbps: null, downloadKbps: null, sharedUsers: 1 } }));
    mockPrisma.session.count.mockResolvedValue(0);

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Accept');
    expect(mockPrisma.session.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'ACTIVE', routerId: { not: 'router-1' } }),
      }),
    );
  });

  it('Accept illimité : pas de Total-Limit quand dataLimitMb est null', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(
      baseVoucher({ plan: { priceXof: 500, durationMinutes: 60, dataLimitMb: null, uploadKbps: null, downloadKbps: null } }),
    );

    const reply = await service.authorize(authDto());

    expect(reply['control:Auth-Type']).toBe('Accept');
    expect(reply).not.toHaveProperty('reply:Mikrotik-Total-Limit');
    expect(reply).not.toHaveProperty('reply:Mikrotik-Rate-Limit');
  });

  it('Accept en mode lien RADIUS : NAS membre READY du lien (roaming), quota partagé plan', async () => {
    const service = buildService();
    // Voucher émis sur router-other ; le NAS demandeur (router-1) est un AUTRE
    // membre READY du lien → le ticket roame et est accepté, même si lui-même
    // n'est pas le routeur émetteur. L'authz ne lit plus radiusDistributable.
    mockPrisma.voucher.findFirst.mockResolvedValue(
      baseVoucher({
        routerId: 'router-other',
        linkId: 'link-1',
        radiusDistributable: false, // le flag de VENTE n'est pas lu en authz
        link: {
          authMode: RouterLinkAuthMode.RADIUS,
          routers: [
            { routerId: 'router-1', radiusReadyAt: new Date() },
            { routerId: 'router-2', radiusReadyAt: new Date() },
          ],
        },
      }),
    );

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Accept');
  });

  it('Reject en mode lien RADIUS : le NAS demandeur est membre mais PENDING (non provisionné)', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(
      baseVoucher({
        routerId: 'router-other',
        linkId: 'link-1',
        link: {
          authMode: RouterLinkAuthMode.RADIUS,
          routers: [
            { routerId: 'router-1', radiusReadyAt: null }, // NAS demandeur PENDING
            { routerId: 'router-2', radiusReadyAt: new Date() },
          ],
        },
      }),
    );

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Reject');
  });

  it('Reject : quota partagé de lien dépassé (conso cumulée de TOUS les vouchers du lien)', async () => {
    const service = buildService();
    // Voucher sans quota plan, mais lien avec quota partagé de 10 Mo.
    mockPrisma.voucher.findFirst.mockResolvedValue(
      baseVoucher({
        linkId: 'link-1',
        plan: { priceXof: 500, durationMinutes: 60, dataLimitMb: null, uploadKbps: null, downloadKbps: null, sharedUsers: 2 },
        link: {
          authMode: RouterLinkAuthMode.RADIUS,
          linkQuotaBytes: 10n * 1024n * 1024n,
          routers: [{ routerId: 'router-1', radiusReadyAt: new Date() }],
        },
      }),
    );
    // 1er aggregate = usedBytes(voucher) ; 2e = linkUsedBytes(link) dépassé.
    mockPrisma.session.aggregate
      .mockResolvedValueOnce({ _sum: { bytesIn: 0n, bytesOut: 0n } })
      .mockResolvedValueOnce({ _sum: { bytesIn: 6n * 1024n * 1024n, bytesOut: 5n * 1024n * 1024n } });

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Reject');
    expect(mockEventLog.warning).toHaveBeenCalledWith(
      expect.anything(),
      'Voucher',
      undefined,
      expect.objectContaining({ reason: 'QUOTA' }),
      expect.objectContaining({ tenantId: 'tenant-1' }),
    );
  });

  it('Accept : quota lien défini mais non dépassé → Total-Limit = min(plan, lien restant)', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(
      baseVoucher({
        linkId: 'link-1',
        // plan 10 Mo, lien 4 Mo : le plus serré (lien) borne Total-Limit.
        link: {
          authMode: RouterLinkAuthMode.RADIUS,
          linkQuotaBytes: 4n * 1024n * 1024n,
          routers: [{ routerId: 'router-1', radiusReadyAt: new Date() }],
        },
      }),
    );
    mockPrisma.session.aggregate
      .mockResolvedValueOnce({ _sum: { bytesIn: 0n, bytesOut: 0n } }) // voucher: rien
      .mockResolvedValueOnce({ _sum: { bytesIn: 1n * 1024n * 1024n, bytesOut: 0n } }); // lien: 1 Mo

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Accept');
    expect(reply).toMatchObject({
      'reply:Mikrotik-Total-Limit': (3n * 1024n * 1024n).toString(),
    });
  });

  it('linkQuotaBytes null → comportement inchangé (un seul aggregate, quota plan seul)', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(
      baseVoucher({
        linkId: 'link-1',
        link: {
          authMode: RouterLinkAuthMode.RADIUS,
          linkQuotaBytes: null,
          routers: [{ routerId: 'router-1', radiusReadyAt: new Date() }],
        },
      }),
    );

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Accept');
    // Pas de 2e aggregate pour le lien quand linkQuotaBytes est null.
    expect(mockPrisma.session.aggregate).toHaveBeenCalledTimes(1);
    expect(reply).toMatchObject({
      'reply:Mikrotik-Total-Limit': (10n * 1024n * 1024n).toString(),
    });
  });

  it('Reject : quota épuisé via agrégat multi-session', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(baseVoucher());
    mockPrisma.session.aggregate.mockResolvedValue({
      _sum: { bytesIn: 6n * 1024n * 1024n, bytesOut: 5n * 1024n * 1024n }, // 11 Mo > 10 Mo
    });

    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Reject');
    expect(mockEventLog.warning).toHaveBeenCalled();
  });

  it.each([VoucherStatus.REVOKED, VoucherStatus.EXPIRED, VoucherStatus.USED])(
    'Reject : statut %s',
    async (status) => {
      const service = buildService();
      mockPrisma.voucher.findFirst.mockResolvedValue(baseVoucher({ status }));
      const reply = await service.authorize(authDto());
      expect(reply['control:Auth-Type']).toBe('Reject');
    },
  );

  it('Reject : voucher non provisionné (mikrotikId absent)', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(baseVoucher({ mikrotikId: null }));
    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Reject');
  });

  it('Reject cross-tenant : voucher d’un autre tenant ET NAS hors lien + audit', async () => {
    const service = buildService();
    mockPrisma.voucher.findFirst.mockResolvedValue(
      baseVoucher({ tenantId: 'tenant-2', routerId: 'router-foreign' }),
    );

    const reply = await service.authorize(authDto());

    expect(reply['control:Auth-Type']).toBe('Reject');
    expect(mockEventLog.warning).toHaveBeenCalledWith(
      expect.anything(),
      'Voucher',
      undefined,
      expect.objectContaining({ reason: 'CROSS_TENANT' }),
      expect.objectContaining({ tenantId: 'tenant-1' }),
    );
  });

  it('Reject : NAS inconnu (resolveNas null)', async () => {
    const service = buildService();
    (service.resolveNas as jest.Mock).mockResolvedValue(null);
    const reply = await service.authorize(authDto());
    expect(reply['control:Auth-Type']).toBe('Reject');
    expect(mockPrisma.voucher.findFirst).not.toHaveBeenCalled();
  });
});
