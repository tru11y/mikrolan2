import { SessionStatus } from '@prisma/client';
import { RadiusActiveDisconnectService } from './radius-active-disconnect.service';

type Session = { routerId: string; voucher: { code: string } };

function build(opts: {
  sessions: Session[];
  enabled?: boolean;
  run?: jest.Mock;
}) {
  const findMany = jest.fn().mockResolvedValue(opts.sessions);
  const prisma = { session: { findMany } };
  const run =
    opts.run ??
    jest.fn(async (_routerId: string, fn: (c: unknown) => Promise<number>) =>
      fn({ command: jest.fn().mockResolvedValue([]) }),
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
      .mockResolvedValueOnce(1);
    const { svc, emit } = build({
      sessions: [
        { routerId: 'r1', voucher: { code: 'ABC' } },
        { routerId: 'r2', voucher: { code: 'DEF' } },
      ],
      run,
    });
    await expect(svc.disconnectVoucherEverywhere('v1')).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenCalledTimes(1);
    const [key, , , context] = emit.mock.calls[0];
    expect(key).toContain('r1');
    expect((context as { routers: string[] }).routers).toEqual(['r1']);
  });

  it('tout OK → aucune alerte', async () => {
    const { svc, emit } = build({
      sessions: [{ routerId: 'r1', voucher: { code: 'ABC' } }],
    });
    await svc.disconnectVoucherEverywhere('v1');
    expect(emit).not.toHaveBeenCalled();
  });

  it('dédoublonne les codes par routeur et coupe par lien', async () => {
    const commands: string[][] = [];
    const run = jest.fn(
      async (_routerId: string, fn: (c: unknown) => Promise<number>) =>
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
