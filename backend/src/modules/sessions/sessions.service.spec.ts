import { ManagementMode, VoucherStatus } from '@prisma/client';
import { SessionsService } from './sessions.service';
import { syncLanSessionsSchema } from './dto/session.schemas';

const mockPrisma: Record<string, any> = {
  router: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn() },
  voucher: { findMany: jest.fn(), updateMany: jest.fn() },
  session: { findMany: jest.fn(), updateMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  notification: { create: jest.fn() },
};

const mockRemote = { run: jest.fn() };
const mockEvents = { publish: jest.fn() };
const mockNotifications = { sendPushToTenant: jest.fn() };

function buildService() {
  return new SessionsService(
    mockPrisma as any,
    mockRemote as any,
    mockEvents as any,
    mockNotifications as any,
  );
}

const ROUTER = { id: 'router-1', mode: ManagementMode.LOCAL, tenantId: 'tenant-1' };

const GENERATED_VOUCHER = {
  id: 'voucher-1',
  code: 'ABC123',
  status: VoucherStatus.GENERATED,
  sessions: [],
  plan: { priceXof: 500 },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockPrisma.router.findFirst.mockResolvedValue(ROUTER);
  mockPrisma.session.findMany.mockResolvedValue([]); // no ended sessions
  mockPrisma.voucher.updateMany.mockResolvedValue({ count: 1 });
  mockPrisma.session.create.mockResolvedValue({});
  mockPrisma.session.update.mockResolvedValue({});
  mockPrisma.notification.create.mockResolvedValue({});
});

const activeSession = (user = 'ABC123') => [
  { id: 'rt1', user, ipAddress: '10.0.0.5', macAddress: 'AA:BB', bytesIn: '0', bytesOut: '0', uptime: '1m' },
];

describe('SessionsService — snapshot du prix à l\'activation (audit/51, audit/52)', () => {
  it('écrit le prix exact et la provenance EXACT lors du passage GENERATED → ACTIVE', async () => {
    mockPrisma.voucher.findMany.mockResolvedValue([GENERATED_VOUCHER]);

    await buildService().syncFromLan('router-1', activeSession());

    expect(mockPrisma.voucher.updateMany).toHaveBeenCalledWith({
      where: { id: 'voucher-1', status: VoucherStatus.GENERATED },
      data: expect.objectContaining({
        status: VoucherStatus.ACTIVE,
        priceXofAtActivation: 500,
        priceSnapshotSource: 'EXACT',
      }),
    });
  });

  it('écrit usedAt dans la même opération que le snapshot de prix', async () => {
    mockPrisma.voucher.findMany.mockResolvedValue([GENERATED_VOUCHER]);

    await buildService().syncFromLan('router-1', activeSession());

    const call = mockPrisma.voucher.updateMany.mock.calls[0][0];
    expect(call.data.usedAt).toBeInstanceOf(Date);
    expect(call.data.priceXofAtActivation).toBe(500);
  });

  it("retry (l'updateMany conditionnel échoue) ne réécrit rien et n'ouvre pas de session", async () => {
    mockPrisma.voucher.findMany.mockResolvedValue([GENERATED_VOUCHER]);
    mockPrisma.voucher.updateMany.mockResolvedValue({ count: 0 }); // un autre tick est arrivé avant

    await buildService().syncFromLan('router-1', activeSession());

    expect(mockPrisma.voucher.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.session.create).not.toHaveBeenCalled();
  });

  it('double activation concurrente ne produit qu\'une seule promotion (verrou optimiste préexistant, snapshot inclus)', async () => {
    // Deux ticks quasi simultanés sur le même voucher : le premier gagne
    // (count:1), le second échoue la condition WHERE status=GENERATED (count:0).
    mockPrisma.voucher.findMany.mockResolvedValue([GENERATED_VOUCHER]);
    mockPrisma.voucher.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    const service = buildService();
    await service.syncFromLan('router-1', activeSession());
    await service.syncFromLan('router-1', activeSession());

    expect(mockPrisma.session.create).toHaveBeenCalledTimes(1);
  });

  it('une activation ultérieure du forfait (changement de Plan.priceXof) n\'affecte pas le snapshot déjà écrit — le voucher est déjà ACTIVE, jamais repris par la branche firstSight', async () => {
    const alreadyActive = {
      ...GENERATED_VOUCHER,
      status: VoucherStatus.ACTIVE,
      plan: { priceXof: 999 }, // prix modifié depuis l'activation initiale
      sessions: [{ id: 'sess-1' }],
    };
    mockPrisma.voucher.findMany.mockResolvedValue([alreadyActive]);

    await buildService().syncFromLan('router-1', activeSession());

    // Branche "session déjà ouverte" : aucun updateMany sur Voucher n'est
    // jamais déclenché, donc aucune réécriture du snapshot ni du statut —
    // seule la Session (compteurs live) est rafraîchie.
    expect(mockPrisma.voucher.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.session.update).toHaveBeenCalled();
  });

  it("le prix ne peut jamais être fourni par le client — aucune entrée de syncFromLan ne porte de montant", async () => {
    mockPrisma.voucher.findMany.mockResolvedValue([GENERATED_VOUCHER]);
    const maliciousActive = [
      { id: 'rt1', user: 'ABC123', ipAddress: '10.0.0.5', macAddress: 'AA:BB', bytesIn: '0', bytesOut: '0', uptime: '1m' },
    ] as any;
    // Même si un champ de prix était injecté dans la payload, LiveSession ne
    // le lit jamais (mapActive n'extrait que user/ip/mac/bytes/uptime).
    (maliciousActive[0] as any).priceXof = 1;

    await buildService().syncFromLan('router-1', maliciousActive);

    const call = mockPrisma.voucher.updateMany.mock.calls[0][0];
    expect(call.data.priceXofAtActivation).toBe(500); // vient de plan.priceXof, pas du payload client
  });

  it('plan/prix non exploitable (<=0) → priceSnapshotSource UNKNOWN, jamais un faux montant, activation non bloquée', async () => {
    mockPrisma.voucher.findMany.mockResolvedValue([
      { ...GENERATED_VOUCHER, plan: { priceXof: 0 } },
    ]);

    await buildService().syncFromLan('router-1', activeSession());

    const call = mockPrisma.voucher.updateMany.mock.calls[0][0];
    expect(call.data.priceXofAtActivation).toBeNull();
    expect(call.data.priceSnapshotSource).toBe('UNKNOWN');
    // L'accès hotspot (ouverture de session) n'est jamais bloqué par cette anomalie.
    expect(mockPrisma.session.create).toHaveBeenCalled();
  });

  it('LOCAL (syncFromLan) et REMOTE (syncActivations) convergent vers le même point d\'écriture privé', async () => {
    // Preuve statique déjà établie (audit/51 §2.1) : les deux méthodes
    // publiques appellent exclusivement `reconcileActive`, jamais un second
    // chemin d'écriture. Test comportemental : REMOTE produit exactement le
    // même appel updateMany que LOCAL pour un scénario identique.
    mockPrisma.voucher.findMany.mockResolvedValue([GENERATED_VOUCHER]);
    mockPrisma.router.findMany.mockResolvedValue([
      { id: 'router-1', tenantId: 'tenant-1' },
    ]);
    mockRemote.run.mockResolvedValue([
      { '.id': 'rt1', user: 'ABC123', address: '10.0.0.5', 'mac-address': 'AA:BB', 'bytes-in': '0', 'bytes-out': '0', uptime: '1m' },
    ]);

    process.env['SYNC_SCHEDULER'] = 'legacy'; // chemin historique testé ici
    try {
      await buildService().syncActivations();
    } finally {
      delete process.env['SYNC_SCHEDULER'];
    }

    expect(mockPrisma.voucher.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          priceXofAtActivation: 500,
          priceSnapshotSource: 'EXACT',
        }),
      }),
    );
  });
});

describe('reconcileActive — ne touche QUE les sessions non-RADIUS (regression audit-p3 radius-quota)', () => {
  it('la détection des sessions terminées est scopée acctSessionId: null', async () => {
    mockPrisma.voucher.findMany.mockResolvedValue([]);
    await buildService().syncFromLan('router-1', activeSession());
    expect(mockPrisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ routerId: 'router-1', acctSessionId: null }),
      }),
    );
  });

  it('le rafraîchissement de session ne vise que la ligne non-RADIUS la plus récente', async () => {
    mockPrisma.voucher.findMany.mockResolvedValue([
      { ...GENERATED_VOUCHER, status: VoucherStatus.ACTIVE, sessions: [{ id: 'lan-sess' }] },
    ]);
    await buildService().syncFromLan('router-1', activeSession());
    const findManyCall = mockPrisma.voucher.findMany.mock.calls[0][0];
    expect(findManyCall.select.sessions.where).toEqual({ routerId: 'router-1', acctSessionId: null });
    expect(mockPrisma.session.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'lan-sess' } }),
    );
  });
});

describe('syncLanSessionsSchema — validation des compteurs d\'octets', () => {
  const row = (over: Record<string, unknown>) => ({
    active: [
      { id: 'rt1', user: 'ABC123', ipAddress: '10.0.0.5', macAddress: 'AA:BB', uptime: '1m', ...over },
    ],
  });

  it('rejette bytesIn non numérique (400 à la frontière Zod)', () => {
    expect(syncLanSessionsSchema.safeParse(row({ bytesIn: 'abc', bytesOut: '0' })).success).toBe(false);
  });

  it('rejette bytesOut non numérique', () => {
    expect(syncLanSessionsSchema.safeParse(row({ bytesIn: '0', bytesOut: 'xx' })).success).toBe(false);
  });

  it('accepte des compteurs entiers non signés', () => {
    const parsed = syncLanSessionsSchema.safeParse(row({ bytesIn: '123', bytesOut: '456' }));
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.active[0].bytesIn).toBe('123');
      expect(parsed.data.active[0].bytesOut).toBe('456');
    }
  });
});

describe('syncActivations — ticket échu encore connecté', () => {
  const liveRow = { '.id': 'rt1', user: 'ABC123', address: '10.0.0.5', 'mac-address': 'AA:BB', 'bytes-in': '0', 'bytes-out': '0', uptime: '1m' };

  afterEach(() => {
    delete process.env['VOUCHER_EXPIRY_CUT_MODE'];
    mockRemote.run.mockReset();
  });

  async function sync(expiresAt: Date | null, cutMode = 'on') {
    process.env['VOUCHER_EXPIRY_CUT_MODE'] = cutMode;
    mockPrisma.router.findMany.mockResolvedValue([{ id: 'router-1', tenantId: 'tenant-1' }]);
    mockPrisma.voucher.findMany.mockResolvedValue([
      { ...GENERATED_VOUCHER, status: VoucherStatus.ACTIVE, routerId: 'router-1', mikrotikId: '*9', expiresAt, sessions: [{ id: 's1' }] },
    ]);
    const command = jest.fn(async (words: string[]) => {
      if (words[0] === '/ip/hotspot/user/print') return [{ '.id': '*9', name: 'ABC123' }];
      return words[0] === '/ip/hotspot/active/print' ? [liveRow] : [];
    });
    mockRemote.run.mockImplementation((_id: string, fn: (c: unknown) => unknown) => fn({ command }));
    process.env['SYNC_SCHEDULER'] = 'legacy';
    try {
      await buildService().syncActivations();
    } finally {
      delete process.env['SYNC_SCHEDULER'];
    }
    return command.mock.calls.map((c) => c[0][0]);
  }

  it('retire l’utilisateur et la session du routeur', async () => {
    const calls = await sync(new Date(Date.now() - 1000));
    expect(calls).toEqual(expect.arrayContaining(['/ip/hotspot/user/remove', '/ip/hotspot/active/remove']));
  });

  it.each(['dry', 'off'])('interrupteur %s : le ticket échu n’est pas coupé', async (cutMode) => {
    const calls = await sync(new Date(Date.now() - 1000), cutMode);
    expect(calls.filter((c) => c!.endsWith('/remove'))).toEqual([]);
  });

  it('ne touche pas un ticket non échu', async () => {
    const calls = await sync(null);
    expect(calls.filter((c) => c!.endsWith('/remove'))).toEqual([]);
  });
});
