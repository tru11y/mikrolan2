import { SessionStatus } from '@prisma/client';
import { RadiusActiveDisconnectService } from './radius-active-disconnect.service';

type Session = { routerId: string; voucher: { code: string } };

/**
 * Client RouterOS factice : `/ip/hotspot/active/print` renvoie une ligne par
 * code « actif » (⇒ removeHotspotActiveByUser > 0), sauf pour les codes listés
 * dans `missing` (⇒ 0 removed ⇒ alerte « session introuvable »). Les `remove`
 * sont comptés dans `removes`.
 */
function fakeClient(opts: { missing?: Set<string>; removes?: string[][] } = {}) {
  const missing = opts.missing ?? new Set<string>();
  const removes = opts.removes ?? [];
  return {
    command: jest.fn(async (words: string[]) => {
      if (words[0] === '/ip/hotspot/active/print') {
        const user = words[2]?.replace('?user=', '') ?? '';
        return missing.has(user) ? [] : [{ '.id': `*${user}`, user }];
      }
      removes.push(words);
      return [];
    }),
  };
}

function build(opts: {
  sessions: Session[];
  enabled?: boolean;
  run?: jest.Mock;
  missing?: Set<string>;
}) {
  const findMany = jest.fn().mockResolvedValue(opts.sessions);
  const prisma = { session: { findMany } };
  const run =
    opts.run ??
    jest.fn(async (_routerId: string, fn: (c: unknown) => Promise<unknown>) =>
      fn(fakeClient({ missing: opts.missing })),
    );
  const remote = { run };
  const config = {
    get: jest.fn().mockReturnValue(opts.enabled ?? true),
  };
  const emit = jest.fn().mockResolvedValue(true);
  const alerts = { emit };
  const svc = new RadiusActiveDisconnectService(
    prisma as any,
    remote as any,
    config as any,
    alerts as any,
  );
  return { svc, findMany, run, emit, config };
}

describe('RadiusActiveDisconnectService', () => {
  it('appelle remove via remote.run pour chaque routeur du voucher', async () => {
    const { svc, run, findMany } = build({
      sessions: [
        { routerId: 'r1', voucher: { code: 'ABC' } },
        { routerId: 'r2', voucher: { code: 'ABC' } },
      ],
    });
    await svc.disconnectVoucherEverywhere('v1');
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { voucherId: 'v1', status: SessionStatus.ACTIVE },
      }),
    );
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.map((c) => c[0]).sort()).toEqual(['r1', 'r2']);
  });

  it('aucune session → no-op (pas de remote.run)', async () => {
    const { svc, run } = build({ sessions: [] });
    await svc.disconnectVoucherEverywhere('v1');
    expect(run).not.toHaveBeenCalled();
  });

  it('flag off → no-op (pas de remote.run)', async () => {
    const { svc, run } = build({
      sessions: [{ routerId: 'r1', voucher: { code: 'ABC' } }],
      enabled: false,
    });
    await svc.disconnectVoucherEverywhere('v1');
    expect(run).not.toHaveBeenCalled();
  });

  it('best-effort : un routeur en échec n’arrête pas les autres + alerte agrégée', async () => {
    const run = jest
      .fn()
      .mockRejectedValueOnce(new Error('routeur injoignable'))
      .mockResolvedValueOnce({ total: 1, notFound: [] });
    const { svc, emit } = build({
      sessions: [
        { routerId: 'r1', voucher: { code: 'ABC' } },
        { routerId: 'r2', voucher: { code: 'DEF' } },
      ],
      run,
    });
    await expect(svc.disconnectVoucherEverywhere('v1')).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledTimes(2);
    const failureAlerts = emit.mock.calls.filter((c) =>
      String(c[0]).startsWith('radius.active-disconnect-failed'),
    );
    expect(failureAlerts).toHaveLength(1);
    const [key, , , context] = failureAlerts[0];
    expect(key).toContain('r1');
    expect((context as { routers: string[] }).routers).toEqual(['r1']);
  });

  it('tout OK (sessions trouvées et coupées) → aucune alerte', async () => {
    const { svc, emit } = build({
      sessions: [{ routerId: 'r1', voucher: { code: 'ABC' } }],
    });
    await svc.disconnectVoucherEverywhere('v1');
    expect(emit).not.toHaveBeenCalled();
  });

  it('session introuvable sur le routeur → alerte « fuite conso possible »', async () => {
    const { svc, emit } = build({
      sessions: [{ routerId: 'r1', voucher: { code: 'ABC' } }],
      missing: new Set(['ABC']),
    });
    await svc.disconnectVoucherEverywhere('v1');
    expect(emit).toHaveBeenCalledTimes(1);
    const [key, title, body, context] = emit.mock.calls[0];
    expect(key).toBe('radius.active-disconnect-missing:r1:ABC');
    expect(title).toContain('introuvable');
    expect(body).toContain('ABC');
    expect(body).toContain('r1');
    expect(body).toContain('fuite conso possible');
    expect(context).toEqual({ routerId: 'r1', code: 'ABC' });
  });

  it('une alerte par code introuvable (plusieurs codes même routeur)', async () => {
    const { svc, emit } = build({
      sessions: [
        { routerId: 'r1', voucher: { code: 'ABC' } },
        { routerId: 'r1', voucher: { code: 'DEF' } },
      ],
      missing: new Set(['ABC', 'DEF']),
    });
    await svc.disconnectLinkEverywhere('link1');
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls.map((c) => c[0]).sort()).toEqual([
      'radius.active-disconnect-missing:r1:ABC',
      'radius.active-disconnect-missing:r1:DEF',
    ]);
  });

  it('dédoublonne les codes par routeur et coupe par lien', async () => {
    const commands: string[][] = [];
    const run = jest.fn(
      async (_routerId: string, fn: (c: unknown) => Promise<unknown>) =>
        fn({
          command: jest.fn(async (words: string[]) => {
            commands.push(words);
            return words[0] === '/ip/hotspot/active/print'
              ? [{ '.id': '*1', user: words[2]?.replace('?user=', '') }]
              : [];
          }),
        }),
    );
    const { svc, findMany } = build({
      sessions: [
        { routerId: 'r1', voucher: { code: 'ABC' } },
        { routerId: 'r1', voucher: { code: 'ABC' } },
        { routerId: 'r1', voucher: { code: 'DEF' } },
      ],
      run,
    });
    await svc.disconnectLinkEverywhere('link1');
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: SessionStatus.ACTIVE, voucher: { linkId: 'link1' } },
      }),
    );
    // un seul routeur, deux codes distincts → 2 prints
    const prints = commands.filter((c) => c[0] === '/ip/hotspot/active/print');
    expect(prints).toHaveLength(2);
  });
});
